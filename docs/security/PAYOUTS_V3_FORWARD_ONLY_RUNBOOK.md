# PAYOUTS V3 — POLÍTICA FORWARD-ONLY Y RUNBOOK

**Clasificación:** interno y confidencial<br>
**Modo:** documentación local. Este documento no aplica migraciones, no despliega Edge Functions, no reactiva el cron y no ejecuta transferencias.<br>
**Alcance:** migraciones v2/v3/v4 de payouts, Edge `process-weekly-payouts` v3 y verificación operativa antes de producción.

---

## 0. Dependencia Phase 2F integrada localmente

La integración local desde el commit local `8db8e89` (no ancestro de `HEAD`) agregó lo siguiente. `2F-2a`/`2F-2b` fueron publicadas después en `6590914` y modificadas localmente (btrim) en `be977ee`; el handler está en `be977ee`, el gateway y v2/v3 en `d1f27d5`, y v4 en `1e75f79`. Ninguno fue aplicado:

- handler `server.mjs` con `record_webhook_payment_event(...)`;
- hotfix `20261125100000_phase2f_payment_events_privilege_hotfix.sql`;
- gateway `20261125110000_payments_payment_gateway_id.sql` (nueva, local);
- `2F-2a` `20261127120000_phase2f_integrity_compatibility.sql`;
- `2F-2b` `20261128120000_phase2f_integrity_enforcement.sql`;
- tests y documentación Phase 2F.

Secuencia: preflight → baseline de recuperación solo si se aprueba → hotfix → gateway → elegibilidad → `2F-2a` → backend con RPC → verificación del webhook → `2F-2b` → v2 → v3 → v4 → Edge.

**Bloqueos:** `payment_events` está clasificado como **C. DDL NOT RECOVERABLE** (D-012); no existe `CREATE TABLE` versionado ni fuente fiable. La hipótesis de aprovisionamiento fuera de Git no está confirmada. No se creó DDL especulativo. El baseline de recuperación es un diseño **no aprobado, no creado y no aplicado**. `appointments` y `profiles.user_id` tampoco están versionados. El índice `payment_events_success_payment_once` requiere preflight porque `IF NOT EXISTS` no corrige una definición homónima distinta. El esquema remoto de `payment_gateway_id` no se verificó en esta tarea. No aplicar v2/v3/v4 ni desplegar el Edge hasta cerrar estos puntos y obtener autorización. El estado de producción no se verificó en esta tarea.

---

## 1. Decisión

Las migraciones de payouts son **forward-only**:

- no existe migración `down`;
- no se restauran firmas RPC v2;
- no se eliminan, fusionan ni reescriben pagos históricos automáticamente;
- cualquier corrección posterior se implementa como una migración nueva, revisada y probada.

La razón es que v3 reemplaza la identidad de claims (`claim_key`), agrega el bridge `payout_claim_payments`, endurece ownership y elimina firmas RPC anteriores. Un rollback parcial dejaría estados financieros ambiguos.

---

## 2. Componentes

| Componente | Archivo | Estado |
|---|---|---|
| v2 transaccional | `supabase/migrations/20261130120000_payout_claim_transactional.sql` | Versionado en `d1f27d5`; no aplicado |
| v3 recovery/exclusividad | `supabase/migrations/20261201120000_payout_claim_recovery_exclusivity.sql` | Versionado en `d1f27d5`; no aplicado |
| v4 unicidad/inmutabilidad | `supabase/migrations/20261202120000_payout_gateway_uniqueness_and_immutability.sql` | Versionado en `1e75f79`; no aplicado |
| Edge v3 | `supabase/functions/process-weekly-payouts/index.ts` | Versionado en `d1f27d5`; no desplegado |
| Tests PGlite | `server/payoutIntegrity.test.mjs` | 78/78 local |
| Test PostgreSQL real | `server/payoutPostgresConcurrency.test.mjs` | 12/12 local contra PostgreSQL 17 en Docker |

La migración v4 agrega:

- índice único parcial `payments_payment_gateway_id_unique` sobre `btrim(payment_gateway_id)` para valores no nulos y no vacíos;
- preflight que falla con `PAYMENTS_GATEWAY_UNIQUE_INDEX_INVALID` si existe un índice homónimo no único, inválido o con definición más débil;
- preflight que falla con `PAYMENT_GATEWAY_ID_DUPLICATE` si existen duplicados históricos;
- preflight de alineación entre `payments.payout_claim_id`, `payout_claim_payments` y `payout_claims.payment_ids`;
- triggers que bloquean UPDATE/DELETE del bridge y cambios de identidad/delete de claims;
- revocación de DML directo sobre `payout_claims` y `payout_claim_payments` para `PUBLIC`, `anon`, `authenticated` y `service_role`;
- `SELECT` para `service_role` y ejecución de RPC `SECURITY DEFINER` como owner.

No agrega columnas de proveedor ni de cuenta. Si se introduce un segundo proveedor o un scope de cuenta, reemplazar el índice por un diseño `UNIQUE (provider, account_scope, external_id)` en una migración nueva.

---

## 3. Precondiciones antes de aplicar

No aplicar v2/v3/v4 si alguna precondición falla.

1. Preservar evidencia de pagos, eventos, payouts, claims, cron y logs con acceso restringido.
2. Confirmar que `weekly-payouts` sigue suspendido y que no se reactivará durante la ventana.
3. Confirmar que Phase 2F está aplicada o que se aplicará antes de v4, con respaldo y autorización separada, y que existe un baseline de recuperación de `payment_events` aprobado y aplicado antes del hotfix, o un bootstrap autorizado; si no, detenerse. El baseline no está aprobado, creado ni aplicado en esta tarea.
4. Verificar que el esquema productivo tiene `payments.payment_gateway_id` (o aplicar la migración local `20261125110000`), `confirmed_at`, `confirmation_source`, `payout_eligible` y las columnas de payout esperadas. Verificar también `profiles.user_id`, la policy admin, la definición real de `payment_events_success_payment_once` y, si se usa FK, la existencia de `appointments`.
5. Verificar que `mercadopago_accounts` existe en el entorno; no está definida en las migraciones versionadas.
6. Confirmar que ningún proceso legacy escribe directamente en `payout_claims` o `payout_claim_payments`.
7. Confirmar que el Edge v3 se desplegará junto con las migraciones; el Edge v27 no es compatible.

---

## 4. Preflight de solo lectura

Ejecutar en una transacción de solo lectura o en una réplica. No modificar datos.

### 4.1 Duplicados de gateway

```sql
SELECT btrim(payment_gateway_id) AS gateway_id, count(*) AS rows
FROM public.payments
WHERE payment_gateway_id IS NOT NULL
  AND btrim(payment_gateway_id) <> ''
GROUP BY btrim(payment_gateway_id)
HAVING count(*) > 1
ORDER BY rows DESC, gateway_id;
```

Resultado esperado: **cero filas**. Si hay filas, detenerse. La migración v4 fallará con `PAYMENT_GATEWAY_ID_DUPLICATE` y no modificará datos.

### 4.2 Pagos con claim sin bridge

```sql
SELECT p.id
FROM public.payments p
LEFT JOIN public.payout_claim_payments b ON b.payment_id = p.id
WHERE p.payout_claim_id IS NOT NULL
  AND b.payment_id IS NULL
LIMIT 20;
```

Resultado esperado: **cero filas**. Si hay filas, v4 falla con `PAYOUT_PAYMENT_WITHOUT_BRIDGE`.

### 4.3 Pagos con claim distinto al bridge

```sql
SELECT p.id
FROM public.payments p
JOIN public.payout_claim_payments b ON b.payment_id = p.id
WHERE p.payout_claim_id IS DISTINCT FROM b.payout_claim_id
LIMIT 20;
```

Resultado esperado: **cero filas**. Si hay filas, v4 falla con `PAYOUT_PAYMENT_CLAIM_MISMATCH`.

### 4.4 Sets de bridge distintos a `payout_claims.payment_ids`

```sql
SELECT c.execution_id
FROM public.payout_claims c
WHERE (
  SELECT array_agg(b.payment_id ORDER BY b.payment_id)
  FROM public.payout_claim_payments b
  WHERE b.payout_claim_id = c.execution_id
) IS DISTINCT FROM (
  SELECT array_agg(pid ORDER BY pid)
  FROM unnest(c.payment_ids) AS pid
)
LIMIT 20;
```

Resultado esperado: **cero filas**. Si hay filas, v4 falla con `PAYOUT_CLAIM_BRIDGE_SET_MISMATCH`.

### 4.5 Privilegios y triggers actuales

```sql
SELECT grantee, table_name, privilege_type
FROM information_schema.role_table_grants
WHERE table_schema = 'public'
  AND table_name IN ('payout_claims', 'payout_claim_payments')
ORDER BY table_name, grantee, privilege_type;

SELECT tgname
FROM pg_trigger
WHERE tgrelid IN ('public.payout_claims'::regclass, 'public.payout_claim_payments'::regclass)
  AND NOT tgisinternal
ORDER BY tgname;
```

---

## 5. Secuencia de aplicación

La secuencia es estricta:

1. Completar la secuencia Phase 2F: baseline de recuperación solo si está aprobado → hotfix → gateway `20261125110000` → elegibilidad → `2F-2a` → backend con RPC → verificación → `2F-2b`. No modificar el orden de migraciones existente sin autorización.
2. Verificar que `payment_events` existe con DDL base fiable o, solo si se aprueba, con un baseline de recuperación, y que `payment_events_success_payment_once` coincide con la definición esperada. Si no, detenerse. El baseline no está aprobado, creado ni aplicado.
3. Aplicar `20261130120000_payout_claim_transactional.sql` (v2).
4. Aplicar `20261201120000_payout_claim_recovery_exclusivity.sql` (v3).
5. Aplicar `20261202120000_payout_gateway_uniqueness_and_immutability.sql` (v4).
6. Verificar índice, triggers, privilegios y RPCs.
7. Desplegar el Edge v3 con `service_role`.
8. Mantener `weekly-payouts` suspendido hasta autorización explícita posterior.

No aplicar v2/v3/v4 antes de Phase 2F. No aplicar v4 antes de v2/v3. No desplegar el Edge v3 antes de v4. No reactivar el cron como parte de este runbook.

---

## 6. Verificación posterior

### 6.1 Índice único

```sql
SELECT indexname, indexdef
FROM pg_indexes
WHERE schemaname = 'public'
  AND tablename = 'payments'
  AND indexname = 'payments_payment_gateway_id_unique';
```

Debe existir y ser `UNIQUE` sobre `btrim(payment_gateway_id)` con predicado no nulo/no vacío.

### 6.2 Triggers

```sql
SELECT tgname
FROM pg_trigger
WHERE tgrelid IN ('public.payout_claims'::regclass, 'public.payout_claim_payments'::regclass)
  AND NOT tgisinternal
ORDER BY tgname;
```

Deben aparecer:

- `zz_protect_payout_claim_identity`
- `zz_protect_payout_claim_payment_bridge`

### 6.3 Privilegios de `service_role`

```sql
SELECT table_name, privilege_type
FROM information_schema.role_table_grants
WHERE table_schema = 'public'
  AND grantee = 'service_role'
  AND table_name IN ('payout_claims', 'payout_claim_payments')
ORDER BY table_name, privilege_type;
```

Resultado esperado: solo `SELECT` en ambas tablas. No debe haber `INSERT`, `UPDATE`, `DELETE` ni `TRUNCATE`.

### 6.4 RPC bajo `service_role`

```sql
BEGIN;
SET LOCAL ROLE service_role;
SELECT public.build_payout_claim_key(
  '00000000-0000-4000-a000-000000000001'::uuid,
  'CLP',
  ARRAY['00000000-0000-4000-a000-000000000011'::uuid],
  ARRAY[40000]::bigint[]
);
ROLLBACK;
```

Debe ejecutar sin error de permisos. Las RPC de claim/begin/finalize corren como owner `SECURITY DEFINER`, no como `service_role`.

### 6.5 Inmutabilidad

Con un claim de prueba en un entorno no productivo:

```sql
UPDATE public.payout_claim_payments SET payment_id = payment_id;
```

Debe fallar con `PAYOUT_CLAIM_BRIDGE_UPDATE_FORBIDDEN`.

```sql
DELETE FROM public.payout_claim_payments;
```

Debe fallar con `PAYOUT_CLAIM_BRIDGE_DELETE_FORBIDDEN`.

```sql
UPDATE public.payout_claims SET total_amount = total_amount;
```

Debe fallar con `PAYOUT_CLAIM_IDENTITY_IMMUTABLE`.

```sql
DELETE FROM public.payout_claims;
```

Debe fallar con `PAYOUT_CLAIM_DELETE_FORBIDDEN`.

---

## 7. Fallos y recuperación

### 7.1 v4 falla por duplicado de gateway

- La migración no modifica datos.
- No borrar ni fusionar pagos automáticamente.
- Reconciliar manualmente contra evidencia de Mercado Pago y aprobación financiera.
- Volver a ejecutar v4 solo cuando el preflight 4.1 devuelva cero filas.

### 7.2 v4 falla por bridge/claim inconsistente

- No continuar con el despliegue.
- Revisar si el claim fue creado por una versión anterior, un proceso manual o una recuperación incompleta.
- No liberar pagos ni claims automáticamente.
- Corregir con una migración forward-only revisada, no con DML manual no documentado.

### 7.3 Edge desplegado con error

- Mantener `weekly-payouts` suspendido.
- No reactivar el cron para “probar”.
- Corregir el Edge con un nuevo despliegue coordinado.
- Si hay claims en `provider_pending`, no reintentar transferencias; usar reconciliación.

### 7.4 Resultado ambiguo del proveedor

Un timeout, error de red, respuesta no parseable o referencia sin estado deja el claim en `reconciliation_required` y los pagos en `processing`.

- No reintentar automáticamente.
- No liberar el claim.
- Reconciliar contra el estado de cuenta/transferencia del proveedor.
- Finalizar solo mediante el proceso controlado, con referencia de proveedor no vacía.

### 7.5 Claim perdido o stale

- `recover_payout_claims` recupera claims `claimed` y `provider_pending` stale.
- `provider_pending` stale pasa a `reconciliation_required`, no a `claimed`.
- Un claim recuperado no se reasigna a otro worker sin reconciliación.

---

## 8. Evidencia de pruebas locales

Comandos ejecutados:

```bash
npm run test:unit -- server/payoutIntegrity.test.mjs
npm run test:unit -- server/payoutIntegrity.test.mjs server/payoutPostgresConcurrency.test.mjs
npm run test:unit -- server/paymentGatewayMigration.test.mjs server/payoutEligibilityMigration.test.mjs server/paymentEventPersistence.test.mjs server/phase2fIntegrity.test.mjs server/phase2fPrivilegeHotfix.test.mjs server/phase2fPostgres17.integration.test.mjs
```

Resultados locales:

- Fase 2F PGlite: **22/22 tests passed**.
- Payouts PGlite: **78/78 tests passed**.
- PostgreSQL 17 real en Docker: **12/12 tests passed**.
- Suite combinada de payouts: **90/90 tests passed**.
- El test real usa dos conexiones `pg` independientes y barreras explícitas para:
  - mismo claim identity;
  - sets de pagos solapados;
  - `begin_payout_transfer` concurrente con una sola autorización simulada;
  - `finalize_payout_claim` concurrente con un solo log.
- El proveedor del test es simulado; no se llamó a Mercado Pago.

Limitaciones:

- No sustituye staging ni producción.
- No valida el esquema productivo ni Phase 2F aplicada.
- No valida rendimiento ni carga.
- No cubre múltiples proveedores o cuentas.
- No autoriza reactivar el cron.

---

## 9. Riesgos residuales

| Riesgo | Estado |
|---|---|
| Phase 2F no aplicada / esquema productivo no verificado | Abierto |
| `mercadopago_accounts` sin migración versionada | Abierto |
| Duplicados históricos de gateway | Se detectan y bloquean; reconciliación manual pendiente |
| Bridge/claim inconsistente histórico | Se detecta y bloquea; corrección manual pendiente |
| `service_role` conserva DML en `payments` | Fuera del alcance de v4; evaluar en fase separada |
| Compromiso del owner de funciones `SECURITY DEFINER` | Riesgo de plataforma; no resuelto por v4 |
| Sin migración down | Política deliberada forward-only |
| Cron sigue suspendido | Requisito vigente |
| Edge v27 incompatible con v3 | Requiere despliegue coordinado |

---

## 10. Criterio de salida

Este runbook se considera completo solo cuando, en un entorno autorizado:

1. v2/v3/v4 se aplicaron en orden;
2. los preflight devolvieron cero filas;
3. índice, triggers y privilegios coinciden con la sección 6;
4. el Edge v3 está desplegado y verificado;
5. `weekly-payouts` sigue suspendido;
6. existe evidencia de pruebas contra una copia representativa de producción;
7. hay autorización explícita para cualquier reactivación.
