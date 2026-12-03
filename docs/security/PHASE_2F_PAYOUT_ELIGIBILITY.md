# FASE 2F — ELEGIBILIDAD DE PAYOUT Y AISLAMIENTO LEGACY

**Modo:** implementación local. No se aplicó nada en producción, no se desplegó ningún Edge Function, no se reactivó el cron y no se modificaron pagos ni datos históricos.

> **Actualización 3 dic 2026 (D-013):** este documento describe la migración de elegibilidad. Desde `8db8e89` se integraron localmente, **sin commit ni push**, el handler `server.mjs`, el hotfix `20261125100000`, `2F-2a` `20261127120000`, `2F-2b` `20261128120000`, sus tests y esta documentación. En esta tarea se agregaron localmente el bootstrap operativo `supabase/bootstrap/20261125080000_payment_events_operational_bootstrap.sql`, la policy admin JWT `20261125090000_phase2f_payment_events_jwt_admin_policy.sql` y se enmendó el hotfix para autoridad JWT-only con validación exacta de policy (D-013). La suite obligatoria de 4 archivos pasó **32/32**; la suite histórica reportada de **70/70** en 7 archivos **no se reejecutó**. `payment_events` histórico sigue **DDL NOT RECOVERABLE** (D-012); el bootstrap D-013 no es DDL histórico, no se aplicó en producción y no desbloquea la instalación limpia. `2F-2b` preserva SELECT `authenticated` para no romper dashboards admin. El Modelo A y el estado consolidado están en `SECURITY_DECISION_RECORD.md` (D-011, D-012, D-013). El estado de producción no se verificó en esta tarea.

## 1. Objetivo

Permitir que el Edge corregido `process-weekly-payouts` solo pueda transferir pagos con evidencia canónica completa, sin convertir pagos históricos en elegibles. La migración de elegibilidad no modifica el webhook; el endurecimiento del handler fue integrado localmente desde `8db8e89`, sin commit.

La migración cierra el gap detectado:

- el webhook canónico inserta `payments.metadata.provider_payment_id`;
- el webhook **no** setea `payments.payment_gateway_id`;
- el Edge exige `payment_gateway_id` no nulo/no vacío;
- el evento `payment_events.success` se inserta después del pago, con `source=webhook`.

Sin un puente en base de datos, los pagos canónicos futuros no serían elegibles.

## 2. Cambios creados

- `supabase/bootstrap/20261125080000_payment_events_operational_bootstrap.sql` (bootstrap operativo local, D-013; no DDL histórico)
- `supabase/migrations/20261125090000_phase2f_payment_events_jwt_admin_policy.sql` (policy admin JWT, D-013)
- `supabase/migrations/20261125120000_phase2f_payout_eligibility.sql` (ya existente en la rama)
- `supabase/migrations/20261125100000_phase2f_payment_events_privilege_hotfix.sql` (enmendado para JWT-only)
- `supabase/migrations/20261125110000_payments_payment_gateway_id.sql` (nueva migración local)
- `supabase/migrations/20261127120000_phase2f_integrity_compatibility.sql` (`2F-2a`)
- `supabase/migrations/20261128120000_phase2f_integrity_enforcement.sql` (`2F-2b`)
- `server/payoutEligibilityMigration.test.mjs`
- `server/paymentEventPersistence.test.mjs`
- `server/payoutIntegrity.test.mjs` actualizado para aplicar la migración real en PGlite
- `server/phase2fIntegrity.test.mjs`
- `server/phase2fPrivilegeHotfix.test.mjs`
- `server/phase2fPostgres17.integration.test.mjs`
- `server/paymentGatewayMigration.test.mjs` (validación estática local)
- `docs/security/PHASE_2F_PAYOUT_ELIGIBILITY.md`

La migración de elegibilidad no modificó webhooks, Edge Functions, cron, RLS existente, servicio B1.1 ni datos de aplicación. El handler del webhook, el hotfix y las migraciones `2F-2a`/`2F-2b` fueron integrados localmente desde `8db8e89`, sin commit.

## 2.1 Hotfix y split de integridad

El hotfix es independiente de la elegibilidad y debe aplicarse antes:

- valida que `payment_events` tenga RLS y una única policy SELECT permissive `TO authenticated` con expresión exacta `public.security_platform_admin()`;
- exige `polwithcheck IS NULL` y rechaza policies SELECT/ALL restantes con `profiles` u otras policies que usen `security_platform_admin()`;
- revoca ALL a `PUBLIC`, `anon` y `authenticated` en `payment_events`;
- re-otorga SELECT a `authenticated` para dashboards admin;
- revoca `TRUNCATE` en `payments` a `PUBLIC`, `anon` y `authenticated`;
- no depende de `profiles.user_id`, no toca `service_role`, datos ni triggers; no crea policies (las crea `20261125090000`).

`2F-2a` agrega el RPC, los helpers, `FOR UPDATE` y el índice único sin bloquear el webhook legacy. `2F-2b` agrega guard, inmutabilidad y evidencia canónica; requiere el backend nuevo. `2F-2b` debe conservar SELECT `authenticated`; revocarlo rompe `FunnelDashboard.tsx:155` y `analytics.tsx:208`.

## 2.2 Escrituras cliente

Se removieron las escrituras cliente de `payment_events` en `src/pages/PaymentSuccess.tsx`, `src/pages/BookingPage.tsx`, `src/components/PreCheckoutModal.tsx`, `src/pages/PaymentFailure.tsx`, `src/utils/paymentLogger.ts` y `src/lib/analytics.ts`. `paymentLogger.ts` se eliminó tras verificar que sus únicos consumidores eran esas cuatro pantallas. En `analytics.ts` se eliminó `trackPaymentEvent`, que no tenía consumidores y era el último insert cliente directo a `payment_events`. El comportamiento visual del checkout no cambia; la evidencia de pago queda exclusivamente en el webhook/RPC.

## 3. Esquema

La migración agrega, de forma idempotente:

| Columna | Tipo | Default | Uso |
|---|---|---|---|
| `confirmed_at` | `timestamptz` | `NULL` | Momento de la confirmación canónica |
| `confirmation_source` | `text` | `NULL` | Solo `mercadopago_webhook` habilita payout |
| `payout_eligible` | `boolean NOT NULL` | `false` | Autorización explícita de payout |

No hace backfill. Todas las filas existentes quedan `payout_eligible=false`, `confirmed_at=NULL`, `confirmation_source=NULL`.

### 3.1 Versionado de `payment_gateway_id`

`payments.payment_gateway_id` existe en el esquema remoto conocido y en `src/integrations/supabase/types.ts`, pero no estaba creada por la cadena de migraciones versionada. La migración local `20261125110000_payments_payment_gateway_id.sql` la declara como `text` solo si falta, rechaza tipos incompatibles, no impone `NOT NULL`, no hace backfill y no crea índices. La unicidad de gateway sigue en la migración v4 de payouts.

Esto hace reproducible la columna desde cero, pero **no prueba el esquema remoto**: tipo real, nulos, duplicados e índice vigente deben verificarse en preflight de solo lectura.

### 3.2 Versionado de `payment_events` — bloqueo de reproducibilidad

`payment_events` histórico está clasificado como **C. DDL NOT RECOVERABLE** (D-012). No existe `CREATE TABLE public.payment_events` en la cadena versionada ni en el historial Git investigado. Las migraciones `20260907000000_rls_gap_closure.sql` y `20260908000000_payments_booking_traceability.sql` asumen que la tabla existe. `src/types/supabase.ts` solo aporta una representación parcial, no DDL histórico. La evidencia disponible es compatible con la hipótesis de aprovisionamiento fuera de la cadena versionada, pero esa hipótesis **no está confirmada**.

D-013 agrega un **bootstrap operativo local** (`supabase/bootstrap/20261125080000_payment_events_operational_bootstrap.sql`) para pruebas, no DDL histórico: crea la tabla si falta, agrega solo columnas opcionales sin `DEFAULT`, valida tipos y constraints esenciales y aborta ante incompatibilidad. No crea FK, índices secundarios, grants ni policies; la PK `id` genera su índice implícito. `appointment_id` queda nullable y sin FK. La policy admin es JWT-only (`security_platform_admin()`), no depende de `profiles.user_id`. `appointments` no tiene `CREATE TABLE` versionado y sigue bloqueando la instalación limpia; el hotfix ya no depende de `profiles.user_id`.

No se inventa DDL histórico ni se reemplaza el esquema real. La instalación limpia y la reproducibilidad completa siguen **bloqueadas** (D-012); el bootstrap D-013 no se aplicó en producción y el estado de producción no se verificó en esta tarea.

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

### 4.7 Reconciliación del índice de idempotencia

`2F-2a` usa `CREATE UNIQUE INDEX IF NOT EXISTS payment_events_success_payment_once ON public.payment_events (payment_id) WHERE event_type = 'success' AND payment_id IS NOT NULL`. `IF NOT EXISTS` no compara la definición: si existe un índice homónimo con otra definición, como `metadata->>payment_id`, la migración no lo corrige y el objetivo de `2F-2a` puede quedar incompleto.

Preflight de solo lectura obligatorio: comparar `pg_indexes.indexdef` o `pg_index` contra el esperado `UNIQUE (payment_id) WHERE event_type = 'success' AND payment_id IS NOT NULL`.

Si la definición difiere: **detenerse y no aplicar 2F-2a**. Estrategia de reconciliación revisada: verificar duplicados; crear un índice único nuevo con nombre temporal; validarlo; eliminar el índice viejo; renombrar el nuevo; registrar todo en una migración revisada. No ejecutar esta estrategia en producción sin autorización ni asumir datos productivos. En esta tarea no se ejecutó SQL remoto.

## 5. Qué no hace

- La migración de elegibilidad no modifica `server.mjs`; el handler se integró localmente por separado.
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

Resultado histórico **reportado en `8db8e89`**: **7 archivos, 70/70 tests passed**. Incluye PGlite, PostgreSQL 17 local con `postgres:17-alpine`, matriz ACL, RLS admin, compatibilidad legacy, enforcement, idempotencia, handler y regresiones de payout. **No reejecutado en esta tarea.**

En esta tarea se ejecutó el subconjunto obligatorio:

```text
npx vitest run server/phase2fPrivilegeHotfix.test.mjs server/phase2fIntegrity.test.mjs server/phase2fPostgres17.integration.test.mjs server/payoutEligibilityMigration.test.mjs
```

Resultado real: **4 archivos, 32/32 tests passed**, incluido PostgreSQL 17 local con Docker. No se reejecutó la suite histórica completa de 7 archivos ni la validación estática `server/paymentGatewayMigration.test.mjs` (2/2 en `8db8e89`).

Cobertura reportada:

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

No ejecutar sin autorización expresa. La secuencia completa de payouts, incluida v2/v3/v4, está en `PAYOUTS_V3_FORWARD_ONLY_RUNBOOK.md`.

1. Respaldar esquema y snapshot de `payments`, `payment_events`, `payout_logs` y cron.
2. Preflight de solo lectura: `payment_events` (tabla, RLS, policies, columnas), índice `payment_events_success_payment_once`, tipo/duplicados de `payment_gateway_id` y estado del cron. Si falta el DDL base de `payment_events`, el bootstrap D-013 no está autorizado para el entorno o el índice difiere, detenerse. D-013 solo autoriza pruebas locales; no es DDL histórico.
3. En pruebas locales, aplicar el bootstrap operativo `20261125080000` (idempotente, sin FK/índices secundarios/grants/policies; PK `id` con índice implícito), luego la policy JWT `20261125090000`, luego el hotfix `20261125100000`; verificar ACL, SELECT admin y rechazo de policies legacy. En producción, no aplicar el bootstrap D-013 sin autorización específica; el baseline histórico sigue sin aprobar. No alterar el orden de las migraciones existentes sin autorización.
4. Aplicar la migración de gateway `20261125110000`; verificar que la columna sea `text`/`varchar` y que no se haya alterado una columna compatible.
5. Aplicar elegibilidad `20261125120000` y `2F-2a` `20261127120000` en ventana de baja escritura.
6. Verificar columnas, constraint, triggers, índice, ACL y que ningún histórico quedó elegible.
7. Desplegar el backend que invoca `record_webhook_payment_event(...)`; validar el webhook.
8. Verificar que el backend nuevo usa el RPC, que el webhook legacy sigue funcionando y que no quedan escrituras directas de `success`; solo entonces continuar.
9. Aplicar `2F-2b` `20261128120000`; verificar guard, inmutabilidad, evidencia canónica y SELECT admin.
10. Desplegar el Edge corregido solo después de la migración.
11. Mantener `weekly-payouts` inactivo.
12. Validar con SQL que la cola elegible sigue en 0 antes de cualquier prueba controlada.
13. Reactivar el cron solo con aprobación explícita y un pago de prueba autorizado.

## 9. Verificación posterior

```sql
-- 1. Columnas
SELECT column_name, data_type, column_default, is_nullable
FROM information_schema.columns
WHERE table_schema='public' AND table_name='payments'
  AND column_name IN ('payment_gateway_id','confirmed_at','confirmation_source','payout_eligible')
ORDER BY column_name;

-- 1.1 Índice de idempotencia: comparar la definición, no solo la existencia
SELECT indexname, indexdef
FROM pg_indexes
WHERE schemaname='public'
  AND tablename='payment_events'
  AND indexname='payment_events_success_payment_once';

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
- **`payment_events` histórico DDL NOT RECOVERABLE:** no existe `CREATE TABLE` versionado ni fuente fiable de aprovisionamiento. La hipótesis de aprovisionamiento fuera de Git no está confirmada. La instalación limpia y la reproducibilidad completa siguen bloqueadas. D-013 crea un bootstrap operativo local explícitamente no histórico, no aplicado en producción, que no desbloquea clean-install.
- **Dependencias no versionadas:** `appointments` no tiene DDL versionado y bloquea la instalación limpia. El hotfix ya no depende de `profiles.user_id`; esa columna sigue sin versionar para el esquema histórico.
- **Orden del hotfix:** una migración posterior a `20261125100000` no puede evitar que el hotfix falle antes. En pruebas locales el orden es bootstrap D-013 → policy JWT → hotfix. En producción, el bootstrap D-013 no se aplica sin autorización específica y el baseline histórico sigue sin aprobar.
- **Autoridad admin:** D-013 define autoridad JWT-only y elimina policies legacy con `profiles`; el hotfix exige una única policy SELECT exacta con `security_platform_admin()`. El estado real de producción no se verificó.
- **Estado de producción no verificado:** este documento no consultó Supabase ni producción en esta tarea.
- **Gateway remoto no verificado en esta tarea:** la migración local hace reproducible la columna desde cero, pero el tipo real, nulos, duplicados e índice de producción no se consultaron.
- **Índice de idempotencia:** `IF NOT EXISTS` no corrige un índice homónimo con otra definición. Requiere preflight y reconciliación manual si difiere.
- **Tests:** la suite histórica 70/70 y la validación estática 2/2 provienen de `8db8e89`; en esta tarea se reejecutó el subconjunto obligatorio de 4 archivos (**32/32**), no la suite completa.
- **RLS de `payment_events`:** conserva SELECT para `authenticated`; el hotfix cierra escrituras cliente y `2F-2b` mantiene SELECT admin. D-013 reemplaza la autoridad legacy por una única policy JWT `security_platform_admin()` y rechaza policies SELECT/ALL con `profiles`; el estado real de producción no se verificó.
- **Grants de `payments`:** siguen amplios para clientes además de RLS; el hotfix solo retira `TRUNCATE`. Endurecer el resto es deuda separada.
- **Dashboards admin:** dependen de SELECT `authenticated` en `payment_events`; cualquier revocación total de SELECT es una regresión.
- **Contrato de metadata:** si en el futuro cambia `metadata.provider_payment_id` o `metadata.source`, la reconciliación deja de funcionar.
- **Pago preexistente por booking:** el webhook no convierte a `succeeded` un `payments` ya existente para el mismo booking; solo inserta si no existe. El flujo canónico actual no crea el pago antes del webhook, pero esta deuda debe vigilarse.
- **Sin backfill:** los históricos permanecen no elegibles. Cualquier backfill futuro requiere evidencia de Mercado Pago y aprobación separada.
- **Cron inactivo:** el sistema no paga automáticamente mientras no se autorice la reactivación.
- **Construcción de tests:** PGlite reproduce el esquema mínimo y PostgreSQL 17 local valida ACL/triggers, pero no sustituye una prueba contra una copia real de producción.

## 12. Dictamen

La integración local de elegibilidad, hotfix, gateway y split `2F-2a`/`2F-2b` está lista para revisión. Cierra el gap técnico entre el webhook canónico y el Edge, bloquea escrituras cliente y preserva los dashboards admin. D-013 agrega un bootstrap operativo local y una policy admin JWT para pruebas, sin reconstruir el DDL histórico. **No es reproducible desde cero**: `payment_events` histórico es **DDL NOT RECOVERABLE** (D-012), el baseline histórico sigue sin aprobar y `appointments` no está versionada. No debe aplicarse en producción ni desplegarse el Edge hasta completar revisión, respaldo, preflight y autorización explícita. El estado de producción no se verificó en esta tarea.
