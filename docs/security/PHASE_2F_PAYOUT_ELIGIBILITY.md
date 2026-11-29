# FASE 2F — ELEGIBILIDAD DE PAYOUT Y AISLAMIENTO LEGACY

**Modo:** implementación local. No se aplicó nada en producción, no se desplegó ningún Edge Function, no se reactivó el cron y no se modificaron pagos ni datos históricos.

> **Actualización 29 nov 2026:** este documento describe la migración de elegibilidad. El hotfix de privilegios `20261125100000`, la compatibilidad `2F-2a` `20261127120000` y el enforcement `2F-2b` `20261128120000` se probaron localmente, sin commit ni push. `2F-2b` preserva SELECT `authenticated` para no romper dashboards admin. La suite Phase 2F pasó **70/70** en 7 archivos, incluido PostgreSQL 17 local. El Modelo A y el estado consolidado están en `SECURITY_DECISION_RECORD.md` (D-011).

## 1. Objetivo

Permitir que el Edge corregido `process-weekly-payouts` solo pueda transferir pagos con evidencia canónica completa, sin convertir pagos históricos en elegibles. La migración de elegibilidad no modifica el webhook; el endurecimiento posterior del handler está en working tree, sin commit.

La migración cierra el gap detectado:

- el webhook canónico inserta `payments.metadata.provider_payment_id`;
- el webhook **no** setea `payments.payment_gateway_id`;
- el Edge exige `payment_gateway_id` no nulo/no vacío;
- el evento `payment_events.success` se inserta después del pago, con `source=webhook`.

Sin un puente en base de datos, los pagos canónicos futuros no serían elegibles.

## 2. Cambios creados

- `supabase/migrations/20261125120000_phase2f_payout_eligibility.sql`
- `supabase/migrations/20261125100000_phase2f_payment_events_privilege_hotfix.sql`
- `supabase/migrations/20261127120000_phase2f_integrity_compatibility.sql` (`2F-2a`)
- `supabase/migrations/20261128120000_phase2f_integrity_enforcement.sql` (`2F-2b`)
- `server/payoutEligibilityMigration.test.mjs`
- `server/payoutIntegrity.test.mjs` actualizado para aplicar la migración real en PGlite
- `server/phase2fIntegrity.test.mjs`
- `server/phase2fPrivilegeHotfix.test.mjs`
- `server/phase2fPostgres17.integration.test.mjs`
- `docs/security/PHASE_2F_PAYOUT_ELIGIBILITY.md`

La migración de elegibilidad no modificó webhooks, Edge Functions, cron, RLS existente, servicio B1.1 ni datos de aplicación. El handler del webhook, el hotfix y las migraciones `2F-2a`/`2F-2b` son cambios locales posteriores, sin commit.

## 2.1 Hotfix y split de integridad

El hotfix es independiente de la elegibilidad y debe aplicarse antes:

- valida que `payment_events` tenga RLS y una policy admin basada en `profiles.user_id` y `auth.uid()`;
- revoca ALL a `PUBLIC`, `anon` y `authenticated` en `payment_events`;
- re-otorga SELECT a `authenticated` para dashboards admin;
- revoca `TRUNCATE` en `payments` a `PUBLIC`, `anon` y `authenticated`;
- no toca `service_role`, datos, triggers ni policies.

`2F-2a` agrega el RPC, los helpers, `FOR UPDATE` y el índice único sin bloquear el webhook legacy. `2F-2b` agrega guard, inmutabilidad y evidencia canónica; requiere el backend nuevo. `2F-2b` debe conservar SELECT `authenticated`; revocarlo rompe `FunnelDashboard.tsx:155` y `analytics.tsx:208`.

## 3. Esquema

La migración agrega, de forma idempotente:

| Columna | Tipo | Default | Uso |
|---|---|---|---|
| `confirmed_at` | `timestamptz` | `NULL` | Momento de la confirmación canónica |
| `confirmation_source` | `text` | `NULL` | Solo `mercadopago_webhook` habilita payout |
| `payout_eligible` | `boolean NOT NULL` | `false` | Autorización explícita de payout |

No hace backfill. Todas las filas existentes quedan `payout_eligible=false`, `confirmed_at=NULL`, `confirmation_source=NULL`.

### Guardia de elegibilidad

`payments_payout_eligible_guard` es un CHECK `NOT VALID`. No escanea ni bloquea históricos, pero se aplica a todo INSERT/UPDATE nuevo y exige, si `payout_eligible=true`:

- `status='succeeded'`
- `confirmed_at IS NOT NULL`
- `confirmation_source='mercadopago_webhook'`
- `payment_gateway_id` no nulo y no vacío
- `currency='CLP'`
- `lawyer_id IS NOT NULL`
- `lawyer_amount > 0`
- `amount > 0`

## 4. Triggers

### 4.1 Autoridad de pagos

`zz_protect_payments_authority` corre `BEFORE INSERT OR UPDATE` en `payments`.

- `service_role` y administradores de plataforma pueden escribir.
- Cualquier otro rol:
  - en INSERT queda forzado a `status=pending`, `payout_status=pending`, `payout_eligible=false`, sin confirmación ni gateway;
  - en UPDATE conserva los valores financieros y de payout de `OLD`.

Esto protege contra llamadas cliente que intenten marcar un pago como exitoso, confirmado o elegible.

### 4.2 Canonicalización del gateway

`zz_canonicalize_payment_gateway` corre `BEFORE INSERT OR UPDATE OF metadata, payment_gateway_id`.

Solo para `service_role`/admin, si:

- `payment_gateway_id` está vacío;
- `metadata.provider='mercadopago'`;
- `metadata.provider_payment_id` no está vacío;

entonces setea `payment_gateway_id = metadata.provider_payment_id`.

No toca pagos históricos por sí solo: solo se ejecuta en escrituras posteriores a la migración.

### 4.3 Confirmación desde `payment_events`

`zz_confirm_payment_from_event` corre `AFTER INSERT` en `payment_events`.

Solo un evento cumple todas las condiciones:

- `event_type='success'`
- `status='completed'`
- `payment_id` no nulo
- `metadata.source='webhook'`
- insertado o promovido por `record_webhook_payment_event()` con EXECUTE de `service_role`

Si además existe un `payments.payment_gateway_id` igual a `payment_events.payment_id`, se ejecuta la reconciliación.

Después de aplicar `2F-2b`, un insert directo de un evento `success/completed/source=webhook` por cualquier rol, **incluido `service_role`**, se rechaza con `42501`. En `2F-2a` el insert directo de `success` con `service_role` sigue permitido para compatibilidad con el webhook legacy; el hotfix ya cierra las escrituras cliente. Solo el RPC privilegiado puede insertar o promover un evento legacy. El trigger queda como defensa en profundidad. Los eventos de analytics sin `source=webhook` no se bloquean, pero nunca confirman un pago. Bajo Modelo A, `service_role` puede invocar el RPC y fabricar evidencia canónica; la autenticidad del webhook se verifica antes en el backend.

### 4.4 Reconciliación

`zz_reconcile_payment_confirmation(uuid)` es la única función que escribe la confirmación. Su EXECUTE se revoca de `PUBLIC`, `anon` y `authenticated`; solo `service_role` puede invocarla:

- busca el primer evento `success/completed/source=webhook` asociado al gateway del pago;
- setea `confirmed_at` solo si aún es `NULL`;
- setea `confirmation_source='mercadopago_webhook'`;
- setea `payout_eligible=true` solo si se cumplen todas las condiciones del guard.

`zz_reconcile_payment_after_write` corre `AFTER INSERT OR UPDATE OF payment_gateway_id, status, currency, lawyer_id, lawyer_amount` en `payments`. Permite reconciliar si el pago y el evento llegan en distinto orden, pero solo para `service_role`/admin.

### 4.5 Bloqueo de claim no elegible

`enforce_payout_eligibility` corre `BEFORE UPDATE OF payout_status`.

Bloquea `pending -> processing` cuando `payout_eligible` no es `true`, con `42501`.

### 4.6 Índice de cola

`payments_payout_queue_idx` cubre `(lawyer_id, created_at)` para pagos:

- `status='succeeded'`
- `payout_status='pending'`
- `payout_eligible=true`

## 5. Qué no hace

- No modifica `server.mjs` ni el webhook.
- No modifica el Edge Function.
- No modifica cron.
- No hace backfill de `payment_gateway_id`, `confirmed_at`, `confirmation_source` ni `payout_eligible`.
- No valida el CHECK contra filas históricas.
- La elegibilidad no endurece RLS ni grants de `payment_events`; el hotfix separado cierra escrituras cliente y conserva SELECT admin, y el trigger de `2F-2b` queda como defensa en profundidad.
- No convierte en elegibles los 4 pagos CLP pendientes ni el pago real de 77.000 USD.
- No autoriza ningún payout real.

## 6. Estado histórico esperado

Después de aplicar la migración, sin backfill:

- los 4 pagos CLP `pending` siguen no elegibles: no tienen gateway ni evento `success/webhook`;
- el pago real `d832f85e-2846-4588-a929-a400cf23601b` sigue no elegible: `currency=usd`, sin `lawyer_amount`, sin gateway; su evento es `source=migration`;
- `payout_logs` sigue en 0;
- el cron `weekly-payouts` (`jobid=1`) sigue inactivo.

## 7. Tests

Comando dirigido:

```text
npx vitest run server/phase2fIntegrity.test.mjs server/phase2fPrivilegeHotfix.test.mjs server/phase2fPostgres17.integration.test.mjs server/payoutEligibilityMigration.test.mjs server/paymentEventPersistence.test.mjs server/payoutIntegrity.test.mjs server/rpcPrivilegeHardening.test.mjs
```

Resultado: **7 archivos, 70/70 tests passed**. Incluye PGlite, PostgreSQL 17 local con `postgres:17-alpine`, matriz ACL, RLS admin, compatibilidad legacy, enforcement, idempotencia, handler y regresiones de payout.

Cobertura nueva:

- migración idempotente;
- histórico con evento `webhook` preexistente no se backfillea;
- gateway derivado de metadata;
- confirmación solo con evento `success/completed/source=webhook`;
- evento `source=migration` no confirma;
- evento de confirmación insertado por rol cliente se rechaza;
- `payout_eligible=true` sin evidencia es rechazado por CHECK;
- `pending -> processing` no elegible es bloqueado;
- pago elegible sí puede pasar a `processing`;
- el Edge real no transfiere filas succeeded/pending CLP sin confirmación completa;
- hotfix: ACL de `payment_events`, SELECT admin, bloqueo de escrituras cliente y `TRUNCATE` en `payments`;
- `2F-2a`: compatibilidad con webhook legacy, RPC idempotente y promoción de eventos legacy;
- `2F-2b`: guard de INSERT directo, inmutabilidad, evidencia canónica, SELECT admin y ACL de `service_role`;
- PostgreSQL 17 local: mismos escenarios sobre `postgres:17-alpine`.

## 8. Secuencia de despliegue recomendada

No ejecutar sin autorización expresa.

1. Respaldar esquema y snapshot de `payments`, `payment_events`, `payout_logs` y cron.
2. Aplicar el hotfix `20261125100000`; verificar ACL y SELECT admin.
3. Aplicar elegibilidad `20261125120000` y `2F-2a` `20261127120000` en ventana de baja escritura.
4. Verificar columnas, constraint, triggers, índice, ACL y que ningún histórico quedó elegible.
5. Desplegar el backend que invoca `record_webhook_payment_event(...)`; validar el webhook.
6. Verificar que el backend nuevo usa el RPC, que el webhook legacy sigue funcionando y que no quedan escrituras directas de `success`; solo entonces continuar.
7. Aplicar `2F-2b` `20261128120000`; verificar guard, inmutabilidad, evidencia canónica y SELECT admin.
8. Desplegar el Edge corregido solo después de la migración.
9. Mantener `weekly-payouts` inactivo.
10. Validar con SQL que la cola elegible sigue en 0 antes de cualquier prueba controlada.
11. Reactivar el cron solo con aprobación explícita y un pago de prueba autorizado.

## 9. Verificación posterior

```sql
-- 1. Columnas
SELECT column_name, data_type, column_default, is_nullable
FROM information_schema.columns
WHERE table_schema='public' AND table_name='payments'
  AND column_name IN ('confirmed_at','confirmation_source','payout_eligible')
ORDER BY column_name;

-- 2. Históricos: debe devolver 0
SELECT count(*) AS eligible_history
FROM public.payments
WHERE payout_eligible;

-- 3. Confirmaciones: debe devolver 0
SELECT count(*) AS confirmed_history
FROM public.payments
WHERE confirmed_at IS NOT NULL OR confirmation_source IS NOT NULL;

-- 4. Triggers
SELECT tgname
FROM pg_trigger
WHERE tgrelid IN ('public.payments'::regclass, 'public.payment_events'::regclass)
  AND NOT tgisinternal
ORDER BY tgname;

-- 5. Constraint
SELECT conname, convalidated
FROM pg_constraint
WHERE conrelid='public.payments'::regclass
  AND conname='payments_payout_eligible_guard';

-- 6. Cola de payout: debe devolver 0
SELECT count(*) AS eligible_queue
FROM public.payments
WHERE status='succeeded'
  AND payout_status='pending'
  AND payout_eligible;
```

Resultado esperado tras migrar sin backfill: `eligible_history=0`, `confirmed_history=0`, `eligible_queue=0`, guard presente y `convalidated=false`.

## 10. Rollback

Si el Edge todavía no fue desplegado o ya fue revertido:

```sql
BEGIN;
DROP TRIGGER IF EXISTS payments_require_payout_eligibility ON public.payments;
DROP TRIGGER IF EXISTS zz_reconcile_payment_after_write ON public.payments;
DROP TRIGGER IF EXISTS zz_canonicalize_payment_gateway ON public.payments;
DROP TRIGGER IF EXISTS zz_protect_payments_authority ON public.payments;
DROP TRIGGER IF EXISTS zz_confirm_payment_from_event ON public.payment_events;

DROP FUNCTION IF EXISTS public.enforce_payout_eligibility();
DROP FUNCTION IF EXISTS public.zz_reconcile_payment_after_write();
DROP FUNCTION IF EXISTS public.zz_confirm_payment_from_event();
DROP FUNCTION IF EXISTS public.zz_canonicalize_payment_gateway();
DROP FUNCTION IF EXISTS public.zz_protect_payments_authority();
DROP FUNCTION IF EXISTS public.zz_reconcile_payment_confirmation(uuid);

DROP INDEX IF EXISTS public.payments_payout_queue_idx;
ALTER TABLE public.payments DROP CONSTRAINT IF EXISTS payments_payout_eligible_guard;
ALTER TABLE public.payments
  DROP COLUMN IF EXISTS payout_eligible,
  DROP COLUMN IF EXISTS confirmation_source,
  DROP COLUMN IF EXISTS confirmed_at;
COMMIT;
```

No revertir columnas mientras el Edge desplegado las consulte. Primero revertir el Edge y mantener el cron inactivo.

## 11. Riesgos residuales

- **Sin staging:** la migración y los triggers no se han probado contra una copia real de producción.
- **RLS de `payment_events`:** conserva SELECT para `authenticated`; el hotfix cierra escrituras cliente y `2F-2b` mantiene SELECT admin. La policy `Admins can view all payment events` usa `profiles.id` y queda como deuda. `docs/security/sql/05_payment_events_lockdown.sql` sigue siendo una recomendación separada.
- **Grants de `payments`:** siguen amplios para clientes además de RLS; el hotfix solo retira `TRUNCATE`. Endurecer el resto es deuda separada.
- **Dashboards admin:** dependen de SELECT `authenticated` en `payment_events`; cualquier revocación total de SELECT es una regresión.
- **Contrato de metadata:** si en el futuro cambia `metadata.provider_payment_id` o `metadata.source`, la reconciliación deja de funcionar.
- **Pago preexistente por booking:** el webhook no convierte a `succeeded` un `payments` ya existente para el mismo booking; solo inserta si no existe. El flujo canónico actual no crea el pago antes del webhook, pero esta deuda debe vigilarse.
- **Sin backfill:** los históricos permanecen no elegibles. Cualquier backfill futuro requiere evidencia de Mercado Pago y aprobación separada.
- **Cron inactivo:** el sistema no paga automáticamente mientras no se autorice la reactivación.
- **Construcción de tests:** PGlite reproduce el esquema mínimo y PostgreSQL 17 local valida ACL/triggers, pero no sustituye una prueba contra una copia real de producción.

## 12. Dictamen

La elegibilidad, el hotfix y el split `2F-2a`/`2F-2b` están listos para revisión local. Cierran el gap técnico entre el webhook canónico y el Edge, bloquean escrituras cliente y preservan los dashboards admin. No deben aplicarse en producción ni desplegarse el Edge hasta completar revisión, respaldo, preflight y autorización explícita.
