# FASE 2F / PAYOUTS V3 — SEGUNDO PREFLIGHT DE PRODUCCIÓN (SOLO LECTURA)

**Clasificación:** interno y confidencial<br>
**Modo:** documento local de segunda revisión. No se conectó Supabase ni producción, no se ejecutó SQL, no se aplicaron migraciones ni bootstraps, no se desplegó ningún Edge Function, no se reactivó el cron y no se modificaron datos.<br>
**Alcance:** procedimiento reproducible para verificar la integridad local del paquete de remediación (G0) y ejecutar cuatro puertas de solo lectura (G1–G4) antes de aplicar Payouts V3.<br>
**Baseline local:** commits `5683df11b52192d6a7a9c89a2637d32427559eda` (ACL reconciliation), `69e2dfb202ddd9f7220f85afa8cf42ce3574d985` (D-013 FK compatibility bootstrap) y `6590914cefff8ef1243ca59c50339825f00b32b1` (restauración de `2F-2a`/`2F-2b` en `main`).<br>
**Working tree:** los cambios de esta revisión están versionados en los commits locales `d1f27d5` (Edge v3, v2/v3 y gateway), `1e75f79` (v4) y `be977ee` (btrim), más el commit documental de este paquete. G0 verifica ancestría y hashes de D-013/ACL/bootstrap; no sustituye la revisión del diff antes de autorizar.<br>
**Dictamen del documento:** `SECOND PREFLIGHT DOCUMENTATION READY`. **No declara producción READY** y **no autoriza despliegue, migraciones, bootstraps, cron ni pagos**. La autorización es un acto separado, posterior a evidencia completa y aprobación explícita.

---

## 0. Regla de decisión

No aplicar v2, v3 ni v4, no desplegar el Edge `process-weekly-payouts` y no reactivar `weekly-payouts` hasta que G0 y las cuatro puertas de producción estén en **PASS** con evidencia retenida y revisada.

| Puerta | Nombre | Resultado exigido |
|---|---|---|
| G0 | Integridad local del paquete de remediación | PASS |
| G1 | Phase 2F aplicada, policy legacy y ACL exacta | PASS |
| G2 | Estructura real de `public.payment_events` y FK compatible | PASS |
| G3 | Duplicados históricos de gateway y cola elegible | Cero filas, `nonempty_ids > 0`, `eligible_pending = 0`, `eligible_processing = 0`, sin NULL |
| G4 | Definición y validez real del índice `payments_payment_gateway_id_unique` | PASS pre-v4 / PASS post-v4 exacto |

Una puerta no ejecutada es **BLOCKED**, no PASS. Una puerta con salida inesperada es **FAIL**. No se permite compensar una puerta con otra. Un G3 con cero duplicados pero sin IDs de gateway no vacíos es **BLOCKED (vacuo)**, no PASS: no demuestra unicidad con datos reales.

Condición final:

```text
G0 = PASS
G1 = PASS
G2 = PASS
G3 = 0 filas y nonempty_ids > 0
G4 = PASS pre-v4 (post-v4: PASS exacto)
evidencia retenida con timestamps y SHA-256
operador + revisor registrados
autorización separada emitida
```

Si cualquiera falla: **detenerse**. Mantener `weekly-payouts` suspendido y no ejecutar migraciones ni despliegues.

---

## 1. Contexto y límites de este preflight

Este procedimiento verifica el estado observable del catálogo de PostgreSQL. No reconstruye DDL histórico ni demuestra que el esquema sea reproducible desde cero.

Hechos que condicionan la interpretación:

- `public.payment_events` está clasificado como **DDL NOT RECOVERABLE** (D-012). No existe un `CREATE TABLE` histórico versionado ni una fuente fiable confirmada.
- El bootstrap local `supabase/bootstrap/20261125080000_payment_events_operational_bootstrap.sql` es una referencia operativa para pruebas y contrato mínimo. **No es DDL histórico, no es autoridad de producción y no se aplicó en producción.**
- La estructura real de producción es desconocida hasta ejecutar G2. No se debe inventar ni “corregir” con DDL especulativo.
- `appointments`, `profiles.user_id` y `mercadopago_accounts` no están completamente versionadas y quedan fuera de G1–G4; siguen siendo dependencias de despliegue que requieren revisión separada.
- Este documento no verifica autenticidad del webhook, correctness de pagos históricos, integridad de claims ni el estado del cron más allá de lo indicado. Esas son verificaciones adicionales.

Lectura correcta de G1 y G2: G1 confirma que los objetos de Phase 2F esperados existen y tienen la forma esperada; G2 captura la estructura real de `payment_events` y la compara contra el contrato mínimo requerido por las migraciones locales. Ninguna de las dos prueba el origen histórico del DDL.

### 1.1 Correcciones locales incorporadas en esta segunda revisión

Estas correcciones están en commits locales de este paquete y validadas solo contra PostgreSQL local. **No son evidencia de producción.**

| Commit | Archivo | Propósito | Validación local |
|---|---|---|---|
| `5683df11b52192d6a7a9c89a2637d32427559eda` | `supabase/migrations/20261204120000_phase2f_production_acl_reconciliation.sql` | Elimina la policy legacy exacta y reconcilia ACL de `payment_events` | Suite Phase 2F combinada 38/38 |
| `69e2dfb202ddd9f7220f85afa8cf42ce3574d985` | `supabase/bootstrap/20261204130000_payment_events_fk_compatibility_bootstrap.sql` | Bootstrap opt-in que tolera una FK válida de `appointment_id` sin alterarla | PostgreSQL 17: 11/11 |
| `6590914cefff8ef1243ca59c50339825f00b32b1` | `supabase/migrations/20261127120000_phase2f_integrity_compatibility.sql`, `supabase/migrations/20261128120000_phase2f_integrity_enforcement.sql` | Restaura las migraciones faltantes de `2F-2a`/`2F-2b` en `main` | Checkout limpio: 38/38 |
| `d1f27d5` | Edge v3, v2/v3, gateway `20261125110000` y sus tests | Recuperación de claims y unicidad de gateway | 73/73 PGlite + 2/2 gateway |
| `1e75f79` | v4 `20261202120000` y `server/payoutPostgresConcurrency.test.mjs` | Guard de índice único, inmutabilidad y concurrencia | 90/90 (PGlite + PostgreSQL 17) |
| `be977ee` | `server.mjs`, elegibilidad, `2F-2a`/`2F-2b` y tests de webhook | Normalización `btrim` de identidad de gateway | 24/24 focalizado; 149/149 total |

Hashes locales de referencia:

| Archivo | SHA-256 |
|---|---|
| `supabase/bootstrap/20261125080000_payment_events_operational_bootstrap.sql` (D-013) | `3cfd569820783f70a221d81cc3f3c724ae09f45bb5c35d2c5aa34742fd64eb75` |
| `supabase/migrations/20261204120000_phase2f_production_acl_reconciliation.sql` | `66b3bfc41065e6968e068fff0600f253d70068263826348a274e62af5d2e5088` |
| `supabase/bootstrap/20261204130000_payment_events_fk_compatibility_bootstrap.sql` | `bf36b717c2526725c7fd8f0e7ef05860a541dfa97d3ed5cabcf65f0f74931f9b` |

La migración ACL y el bootstrap opt-in **no se han aplicado**. El bootstrap opt-in no autoriza ejecución en producción y no convierte a D-013 en DDL histórico.

---

## 2. Cómo ejecutar y retener evidencia

### 2.1 Requisitos del operador y rol de auditoría

- **Obligatorio:** usar un rol de auditoría de mínimo privilegio, dedicado y de solo lectura.
- **Prohibido:** ejecutar como `postgres`, superusuario, owner de las tablas, `service_role`, `anon`, `authenticated` o cualquier rol con membresía en ellos.
- El rol no debe tener `SUPERUSER`, `BYPASSRLS`, `CREATEROLE`, `CREATEDB`, `REPLICATION`, ownership de objetos de aplicación ni privilegios de escritura sobre `public.payments`, `public.payment_events`, claims o logs.
- Conceder solo lo necesario: `CONNECT`, `USAGE` en `public`, `SELECT` en las tablas/columnas auditadas y lectura de catálogo (`pg_catalog`). Si RLS lo requiere, usar una policy de auditoría explícita; no usar `BYPASSRLS`.
- Preferir una réplica de lectura o una ventana sin escrituras. Si se usa primario, no ejecutar durante procesos de pago.
- Ejecutar en una transacción `READ ONLY`.
- No invocar funciones de aplicación, triggers, RPC ni `EXPLAIN ANALYZE`. `EXPLAIN ANALYZE` ejecuta la consulta.
- No ejecutar `SET ROLE`, `SET SESSION AUTHORIZATION` ni cambiar a un rol privilegiado.
- No usar `CREATE`, `ALTER`, `DROP`, `INSERT`, `UPDATE`, `DELETE`, `TRUNCATE`, `VACUUM`, `ANALYZE` ni `REINDEX`.
- Si no se puede aprovisionar y verificar el rol de mínimo privilegio, el preflight queda **BLOCKED**; no ejecutar con `postgres` como sustituto.
- Si el rol no puede leer `pg_policy`, `pg_class`, `pg_index`, `pg_constraint`, `aclexplode()` o las columnas auditadas, el preflight queda **BLOCKED**. No elevar privilegios para “completar” una consulta.

Plantilla de sesión:

```sql
BEGIN TRANSACTION READ ONLY;
SET LOCAL statement_timeout = '30s';
SET LOCAL lock_timeout = '5s';
SET LOCAL idle_in_transaction_session_timeout = '60s';

SELECT current_database() AS database_name,
       current_user AS database_user,
       version() AS postgres_version,
       now() AS transaction_started_at_utc,
       clock_timestamp() AS captured_at_utc,
       current_setting('transaction_read_only') AS transaction_read_only;

SELECT r.rolname,
       r.rolsuper,
       r.rolbypassrls,
       r.rolcreatedb,
       r.rolcreaterole,
       r.rolreplication,
       pg_has_role(current_user, 'service_role', 'MEMBER') AS is_service_role_member,
       pg_has_role(current_user, 'authenticated', 'MEMBER') AS is_authenticated_member
FROM pg_roles r
WHERE r.rolname = current_user;

-- Ejecutar aquí las consultas de una sola puerta.
-- Repetir clock_timestamp() al final de la puerta para registrar started_at/finished_at.

ROLLBACK;
```

**PASS del rol:** `database_user` no es `postgres`, los atributos peligrosos son `false` y las membresías son `false`. Cualquier otro resultado es **FAIL/BLOCKED**; no continuar.

Ejecutar una puerta por transacción para aislar el contexto y evitar una transacción larga. Repetir el bloque de contexto al inicio de cada puerta.

### 2.2 Evidencia obligatoria y persistible

Guardar en un repositorio de evidencia con acceso restringido:

- identificador de corrida, entorno y proyecto;
- timestamp UTC de inicio y fin de cada consulta (`clock_timestamp()`), no solo de la transacción;
- versión de PostgreSQL, usuario/rol de auditoría y atributos del rol;
- texto SQL exacto ejecutado y su SHA-256;
- salida completa y exportada de cada consulta, incluidas las consultas que devolvieron cero filas, con su SHA-256;
- resultado PASS/FAIL/BLOCKED por consulta y por puerta;
- nombre del operador, nombre del revisor y fecha de revisión;
- desviaciones, timeouts, reintentos, consultas reinterpretadas y cualquier decisión manual.

Formato mínimo por consulta:

| Gate | Consulta | Inicio UTC | Fin UTC | Rol | SQL SHA-256 | Salida SHA-256 | Resultado |
|---|---|---|---|---|---|---|---|
| G1 | 1.5 |  |  |  |  |  |  |
| G2 | 2.7 |  |  |  |  |  |  |
| G3 | 3.2, 3.4 |  |  |  |  |  |  |
| G4 | 4.2 |  |  |  |  |  |  |

No usar capturas de pantalla como única evidencia: exportar texto/CSV y calcular SHA-256 sobre el archivo retenido. No guardar contraseñas, tokens, cadenas de conexión ni claves. Los `payment_gateway_id`, IDs de pagos y IDs de claims son datos confidenciales: mantenerlos en evidencia restringida y no pegarlos en tickets generales ni chats.

Retención: conservar la evidencia junto con el registro de cambio de Payouts V3 y durante cualquier investigación, auditoría o retención legal aplicable. No eliminar la evidencia al cerrar la ventana de despliegue.

### 2.3 Criterio de lectura

- “Cero filas” en consultas de duplicados significa PASS solo si además hay datos no vacíos que prueben la unicidad (ver G3).
- “Una fila con los valores esperados” significa PASS en consultas de objeto.
- “Sin filas” puede significar PASS solo donde este documento lo indique expresamente, por ejemplo un índice aún inexistente antes de v4 o una policy legacy que debe estar ausente.
- Cualquier fila adicional, objeto homónimo, definición más débil, tipo inesperado o valor NULL no previsto requiere **FAIL** o **BLOCKED** según la puerta.
- No convertir un FAIL, un resultado vacuo o un BLOCKED en PASS manualmente. Corregir en una migración nueva, revisada y autorizada.

### 2.4 G0 — Integridad local del paquete de remediación (no producción)

**Objetivo:** verificar que el preflight se ejecuta contra el paquete local autorizado y que D-013 no cambió. Esta puerta es local; no consulta Supabase.

Comandos de verificación:

```bash
git merge-base --is-ancestor 5683df11b52192d6a7a9c89a2637d32427559eda HEAD
git merge-base --is-ancestor 69e2dfb202ddd9f7220f85afa8cf42ce3574d985 HEAD
git merge-base --is-ancestor 6590914cefff8ef1243ca59c50339825f00b32b1 HEAD
shasum -a 256 supabase/bootstrap/20261125080000_payment_events_operational_bootstrap.sql
shasum -a 256 supabase/migrations/20261204120000_phase2f_production_acl_reconciliation.sql
shasum -a 256 supabase/bootstrap/20261204130000_payment_events_fk_compatibility_bootstrap.sql
git diff --exit-code -- supabase/bootstrap/20261125080000_payment_events_operational_bootstrap.sql
git diff --exit-code 5683df11b52192d6a7a9c89a2637d32427559eda..HEAD -- supabase/bootstrap/20261125080000_payment_events_operational_bootstrap.sql
git log --oneline 5683df11b52192d6a7a9c89a2637d32427559eda..HEAD -- supabase/bootstrap/20261125080000_payment_events_operational_bootstrap.sql
```

Hashes esperados:

| Archivo | SHA-256 esperado |
|---|---|
| D-013 `20261125080000_payment_events_operational_bootstrap.sql` | `3cfd569820783f70a221d81cc3f3c724ae09f45bb5c35d2c5aa34742fd64eb75` |
| Migración ACL `20261204120000_phase2f_production_acl_reconciliation.sql` | `66b3bfc41065e6968e068fff0600f253d70068263826348a274e62af5d2e5088` |
| Bootstrap opt-in `20261204130000_payment_events_fk_compatibility_bootstrap.sql` | `bf36b717c2526725c7fd8f0e7ef05860a541dfa97d3ed5cabcf65f0f74931f9b` |

**PASS G0:** los tres commits son ancestros de `HEAD`, los tres hashes coinciden, `git diff --exit-code` no produce salida y el `git log` del rango no muestra cambios en D-013.

**FAIL/BLOCKED G0:** falta un commit, un hash difiere, D-013 aparece modificado o no se puede verificar el paquete local. Detenerse sin ejecutar G1–G4.

G0 no autoriza ejecutar el bootstrap opt-in ni demuestra que D-013 sea DDL histórico.

---

## 3. G1 — Phase 2F aplicada, policy legacy y ACL exacta

### 3.1 Objetivo

Confirmar que el contrato Phase 2F ya está aplicado en producción sobre `public.payments` y `public.payment_events`, incluyendo columnas, guardia, triggers, funciones, policy, RLS y ACL.

### 3.2 Consulta 1.1 — Columnas de `payments`

```sql
SELECT column_name,
       data_type,
       udt_name,
       is_nullable,
       column_default
FROM information_schema.columns
WHERE table_schema = 'public'
  AND table_name = 'payments'
  AND column_name IN (
    'payment_gateway_id',
    'confirmed_at',
    'confirmation_source',
    'payout_eligible'
  )
ORDER BY column_name;
```

Resultado esperado:

| Columna | Tipo esperado | Nullable | Default esperado |
|---|---|---|---|
| `payment_gateway_id` | `text` o `character varying` | YES | ninguno |
| `confirmed_at` | `timestamp with time zone` | YES | ninguno |
| `confirmation_source` | `text` | YES | ninguno |
| `payout_eligible` | `boolean` | NO | `false` |

PASS: las cuatro filas existen, los tipos son compatibles, `payout_eligible` es `NOT NULL DEFAULT false` y `payment_gateway_id` no es de un tipo incompatible.

FAIL/BLOCKED: falta una columna, hay un tipo incompatible, `payout_eligible` permite NULL o no tiene default `false`. Detenerse; no alterar columnas ni hacer backfill desde este procedimiento.

Fuente: `20261125110000_payments_payment_gateway_id.sql`, `20261125120000_phase2f_payout_eligibility.sql`.

### 3.3 Consulta 1.2 — Guardia de elegibilidad

```sql
SELECT conname,
       contype,
       convalidated,
       pg_get_constraintdef(oid) AS definition
FROM pg_constraint
WHERE conrelid = to_regclass('public.payments')
  AND conname = 'payments_payout_eligible_guard';
```

Resultado esperado: una fila con `contype = 'c'` y una definición que impida `payout_eligible = true` salvo que se cumplan todas las condiciones canónicas:

- `status = 'succeeded'`;
- `confirmed_at IS NOT NULL`;
- `confirmation_source = 'mercadopago_webhook'`;
- `payment_gateway_id` no nulo y no vacío;
- `currency = 'CLP'`;
- `lawyer_id IS NOT NULL`;
- `lawyer_amount > 0`;
- `amount > 0`.

PASS: la guardia existe y su definición conserva esas condiciones. Registrar `convalidated`. La cadena local la crea como `NOT VALID` (`convalidated = false`); un `true` es una desviación que requiere revisión, pero no debilita la guardia.

FAIL: no existe, no es un CHECK o su definición omite o debilita alguna condición. Detenerse.

Fuente: `20261125120000_phase2f_payout_eligibility.sql`, redefinida en `20261128120000_phase2f_integrity_enforcement.sql`.

### 3.4 Consulta 1.3 — Triggers de `payments`

```sql
SELECT t.tgname,
       p.proname AS trigger_function,
       pg_get_function_identity_arguments(p.oid) AS function_args,
       t.tgenabled,
       pg_get_triggerdef(t.oid) AS definition
FROM pg_trigger t
JOIN pg_class c ON c.oid = t.tgrelid
JOIN pg_namespace n ON n.oid = c.relnamespace
JOIN pg_proc p ON p.oid = t.tgfoid
WHERE n.nspname = 'public'
  AND c.relname = 'payments'
  AND NOT t.tgisinternal
ORDER BY t.tgname;
```

Resultado esperado, además de cualquier trigger preexistente revisado y aceptado:

| Trigger | Timing / evento | Función |
|---|---|---|
| `payments_require_payout_eligibility` | `BEFORE UPDATE OF payout_status` | `enforce_payout_eligibility()` |
| `zz_canonicalize_payment_gateway` | `BEFORE INSERT OR UPDATE OF metadata, payment_gateway_id` | `zz_canonicalize_payment_gateway()` |
| `zz_enforce_payment_canonical_evidence` | `BEFORE INSERT OR UPDATE OF payout_eligible, payment_gateway_id, status, confirmed_at, confirmation_source` | `zz_enforce_payment_canonical_evidence()` |
| `zz_protect_payments_authority` | `BEFORE INSERT OR UPDATE` | `zz_protect_payments_authority()` |
| `zz_reconcile_payment_after_write` | `AFTER INSERT OR UPDATE OF payment_gateway_id, status, currency, lawyer_id, lawyer_amount` | `zz_reconcile_payment_after_write()` |

PASS: los cinco existen, apuntan a la función correcta y están habilitados (`tgenabled` distinto de `D`). Cualquier trigger adicional debe registrarse y revisarse; un trigger homónimo con otra función o evento es FAIL.

FAIL: falta uno, está deshabilitado, apunta a otra función o su definición difiere. Detenerse.

Fuente: `20261125120000_phase2f_payout_eligibility.sql`, `20261128120000_phase2f_integrity_enforcement.sql`.

### 3.5 Consulta 1.4 — Funciones Phase 2F y dependencia de autoridad

```sql
SELECT p.proname,
       pg_get_function_identity_arguments(p.oid) AS identity_args,
       p.prosecdef AS security_definer,
       p.provolatile,
       p.proconfig,
       pg_get_userbyid(p.proowner) AS owner
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public'
  AND p.proname IN (
    'security_platform_admin',
    'enforce_payout_eligibility',
    'record_webhook_payment_event',
    'zz_canonicalize_payment_gateway',
    'zz_confirm_payment_from_event',
    'zz_enforce_payment_canonical_evidence',
    'zz_guard_payment_events_insert',
    'zz_protect_canonical_payment_events',
    'zz_protect_payments_authority',
    'zz_reconcile_payment_after_write',
    'zz_reconcile_payment_confirmation'
  )
ORDER BY p.proname, identity_args;
```

Resultado esperado:

| Función | Firma esperada | `SECURITY DEFINER` esperado |
|---|---|---|
| `security_platform_admin` | `()` | false |
| `enforce_payout_eligibility` | `()` | false |
| `record_webhook_payment_event` | `(text, numeric, uuid, uuid, jsonb)` | true |
| `zz_canonicalize_payment_gateway` | `()` | false |
| `zz_confirm_payment_from_event` | `()` | true |
| `zz_enforce_payment_canonical_evidence` | `()` | true |
| `zz_guard_payment_events_insert` | `()` | false |
| `zz_protect_canonical_payment_events` | `()` | false |
| `zz_protect_payments_authority` | `()` | false |
| `zz_reconcile_payment_after_write` | `()` | true |
| `zz_reconcile_payment_confirmation` | `(uuid)` | true |

PASS: existen todas las firmas esperadas; las funciones `SECURITY DEFINER` tienen `proconfig` con `search_path` restringido y las funciones de trigger no son definer cuando la cadena local no lo exige. Registrar `owner`, `provolatile` y `proconfig`.

FAIL: falta una función, cambió la firma, una función definer no fija `search_path` o una función no definer aparece como definer sin revisión. Detenerse.

Fuente: `20260915000000_authorization_lockdown.sql` (`security_platform_admin()`), `20261125120000_phase2f_payout_eligibility.sql`, `20261127120000_phase2f_integrity_compatibility.sql`, `20261128120000_phase2f_integrity_enforcement.sql`.

### 3.6 Consulta 1.5 — RLS, policy admin y ACL de `payment_events`

```sql
SELECT c.relrowsecurity,
       c.relforcerowsecurity
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public'
  AND c.relname = 'payment_events';

SELECT pol.polname,
       pol.polcmd,
       pol.polpermissive,
       ARRAY(
         SELECT r.rolname
         FROM pg_roles r
         WHERE r.oid = ANY (pol.polroles)
         ORDER BY r.rolname
       ) AS roles,
       pg_get_expr(pol.polqual, pol.polrelid) AS using_expression,
       pg_get_expr(pol.polwithcheck, pol.polrelid) AS check_expression
FROM pg_policy pol
WHERE pol.polrelid = to_regclass('public.payment_events')
ORDER BY pol.polname;

SELECT c.relname AS table_name,
       CASE WHEN a.grantee = 0::oid THEN 'PUBLIC' ELSE r.rolname END AS grantee,
       a.privilege_type
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
CROSS JOIN LATERAL aclexplode(
  COALESCE(c.relacl, acldefault('r', c.relowner))
) AS a
LEFT JOIN pg_roles r ON r.oid = a.grantee
WHERE n.nspname = 'public'
  AND c.relname = 'payment_events'
  AND (a.grantee = 0::oid OR r.rolname IN ('anon', 'authenticated', 'service_role'))
ORDER BY grantee, a.privilege_type;

SELECT CASE WHEN a.grantee = 0::oid THEN 'PUBLIC' ELSE r.rolname END AS grantee,
       a.privilege_type
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
CROSS JOIN LATERAL aclexplode(
  COALESCE(c.relacl, acldefault('r', c.relowner))
) AS a
LEFT JOIN pg_roles r ON r.oid = a.grantee
WHERE n.nspname = 'public'
  AND c.relname = 'payments'
  AND a.privilege_type = 'TRUNCATE'
  AND (a.grantee = 0::oid OR r.rolname IN ('anon', 'authenticated'))
ORDER BY grantee;
```

Resultado esperado:

- `payment_events` existe y tiene RLS habilitado;
- existe una única policy SELECT permissive `TO authenticated` llamada `payment_events_admin_select`; su columna `roles` debe ser exactamente `{authenticated}`;
- su expresión es exactamente `public.security_platform_admin()` y no tiene `WITH CHECK`;
- una policy `TO PUBLIC` (columna `roles` vacía) es FAIL, aunque su expresión parezca correcta;
- no quedan policies SELECT/ALL legacy basadas en `profiles`;
- no queda la policy `Users can view their own payment events` (ver 1.6);
- la ACL directa de `payment_events` coincide exactamente con la matriz ACL exacta de esta consulta;
- `payments` no tiene `TRUNCATE` para `PUBLIC`, `anon` ni `authenticated`.

Matriz ACL exacta esperada para `public.payment_events`:

| Grantee | Privilegios permitidos |
|---|---|
| `PUBLIC` | ninguno |
| `anon` | ninguno |
| `authenticated` | `SELECT` |
| `service_role` | `SELECT`, `INSERT` |

PASS: se cumple todo, sin grants adicionales. Un grant de escritura cliente, un privilegio no listado o una policy legacy es FAIL.

FAIL/BLOCKED: RLS deshabilitado, policy ausente o distinta, grant adicional, `REFERENCES`/`TRIGGER`/`MAINTAIN` para `service_role` o `TRUNCATE` cliente en `payments`. Detenerse.

Fuente: `20261125090000_phase2f_payment_events_jwt_admin_policy.sql`, `20261125100000_phase2f_payment_events_privilege_hotfix.sql`, `20261128120000_phase2f_integrity_enforcement.sql`, `20261204120000_phase2f_production_acl_reconciliation.sql`.

### 3.7 Consulta 1.6 — Ausencia exacta de la policy legacy de auto-lectura

```sql
SELECT pol.polname,
       pol.polcmd,
       pol.polpermissive,
       ARRAY(
         SELECT r.rolname
         FROM pg_roles r
         WHERE r.oid = ANY (pol.polroles)
         ORDER BY r.rolname
       ) AS roles,
       pg_get_expr(pol.polqual, pol.polrelid) AS using_expression
FROM pg_policy pol
WHERE pol.polrelid = to_regclass('public.payment_events')
  AND pol.polname = 'Users can view their own payment events';
```

Resultado esperado: **cero filas**.

PASS: cero filas. La migración `20261204120000` la elimina por nombre exacto.

FAIL/BLOCKED: cualquier fila. La policy legacy sigue presente; no compensar con grants ni crear una policy equivalente. Detenerse y revisar la aplicación de la migración ACL.

### 3.8 Consulta 1.7 — Privilegios peligrosos de `service_role`

```sql
SELECT a.privilege_type
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
CROSS JOIN LATERAL aclexplode(
  COALESCE(c.relacl, acldefault('r', c.relowner))
) AS a
JOIN pg_roles r ON r.oid = a.grantee
WHERE n.nspname = 'public'
  AND c.relname = 'payment_events'
  AND r.rolname = 'service_role'
  AND a.privilege_type IN ('UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER', 'MAINTAIN')
ORDER BY a.privilege_type;
```

Resultado esperado: **cero filas**.

PASS: cero filas. `service_role` conserva únicamente `SELECT` e `INSERT` en `payment_events`.

FAIL/BLOCKED: cualquier fila. `service_role` conserva privilegios peligrosos; la remediación ACL no está completa. Detenerse.

### 3.9 Criterio G1

G1 es PASS solo si 1.1 a 1.7 cumplen. G1 no cubre la estructura física completa de `payment_events`; eso es G2. Si G1 es PASS pero G2 falla, el preflight global falla.

---

## 4. G2 — Estructura real de `public.payment_events`

### 4.1 Objetivo

Capturar la estructura real de `payment_events`, verificar que sea compatible con el contrato mínimo que requieren las migraciones locales y comprobar si la FK de `appointment_id` sería aceptada por el bootstrap opt-in. Esta puerta **no** afirma que la tabla tenga el DDL histórico correcto ni que sea reproducible desde cero.

### 4.2 Consulta 2.1 — Columnas reales

```sql
SELECT ordinal_position,
       column_name,
       data_type,
       udt_name,
       is_nullable,
       column_default
FROM information_schema.columns
WHERE table_schema = 'public'
  AND table_name = 'payment_events'
ORDER BY ordinal_position;
```

Contrato mínimo esperado:

| Columna | Tipo esperado | Nullable esperado |
|---|---|---|
| `id` | `uuid` | NO |
| `event_type` | `text` | NO |
| `user_id` | `uuid` | YES |
| `payment_id` | `text` | Registrar |
| `appointment_id` | `uuid` | YES |
| `status` | `text` | Registrar |
| `amount` | `numeric` | YES |
| `metadata` | `jsonb` | Registrar |
| `created_at` | `timestamp with time zone` | Registrar |

PASS: existen las nueve columnas con tipos compatibles. `id` y `event_type` no permiten NULL; `user_id`, `appointment_id` y `amount` permiten NULL. Para `payment_id`, `status`, `metadata` y `created_at`, registrar nullability y default: una restricción más estricta es aceptable solo si no bloquea el `INSERT` del RPC. `id` debe aceptar el `INSERT ... RETURNING id` del RPC, por lo que necesita default/identity o una estrategia equivalente ya validada.

FAIL/BLOCKED: falta una columna, un tipo es incompatible, `id` o `event_type` permiten NULL, `id` no tiene default/identity, `created_at` es `NOT NULL` sin default (el RPC no la escribe), o la estructura real contradice el contrato. Detenerse; no inventar DDL ni aplicar el bootstrap sin autorización específica.

Referencia de contrato: `supabase/bootstrap/20261125080000_payment_events_operational_bootstrap.sql`. Esta referencia no es autoridad histórica de producción.

### 4.3 Consulta 2.2 — Primary key, defaults y RLS

```sql
SELECT con.conname,
       con.contype,
       con.convalidated,
       pg_get_constraintdef(con.oid) AS definition,
       ARRAY(
         SELECT a.attname
         FROM unnest(con.conkey) WITH ORDINALITY AS k(attnum, ord)
         JOIN pg_attribute a
           ON a.attrelid = con.conrelid
          AND a.attnum = k.attnum
         ORDER BY k.ord
       ) AS columns
FROM pg_constraint con
WHERE con.conrelid = to_regclass('public.payment_events')
  AND con.contype IN ('p', 'f', 'c')
ORDER BY con.contype, con.conname;

SELECT c.relrowsecurity,
       c.relforcerowsecurity
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public'
  AND c.relname = 'payment_events';
```

Resultado esperado:

- primary key de una sola columna `id`;
- RLS habilitado;
- constraint `payment_events_success_source_guard` presente;
- cualquier FK, CHECK o constraint adicional registrado y revisado;
- una FK sobre `appointment_id` no se declara PASS por sí sola: debe evaluarse con 2.7 contra el contrato del bootstrap opt-in.

PASS: PK de `id` y RLS habilitado, sin constraints inválidos o inesperados que bloqueen el contrato. Registrar el inventario completo.

FAIL/BLOCKED: no hay PK de `id`, la PK es compuesta, RLS está deshabilitado, falta la guardia de success o hay una dependencia no revisada.

### 4.4 Consulta 2.3 — Guardia de eventos success

```sql
SELECT conname,
       contype,
       convalidated,
       pg_get_constraintdef(oid) AS definition
FROM pg_constraint
WHERE conrelid = to_regclass('public.payment_events')
  AND conname = 'payment_events_success_source_guard';
```

Resultado esperado: una fila con una definición que exija, para `event_type = 'success'`:

- `status = 'completed'`;
- `payment_id IS NOT NULL`;
- `btrim(payment_id) <> ''`;
- `metadata->>'source' = 'webhook'`.

PASS: existe y conserva esas condiciones. La cadena local la crea como `NOT VALID`; registrar `convalidated`.

FAIL: no existe o su definición permite un success sin esas condiciones. Detenerse.

Fuente: `20261128120000_phase2f_integrity_enforcement.sql`.

### 4.5 Consulta 2.4 — Índices de `payment_events`

```sql
SELECT i.relname AS index_name,
       x.indisunique,
       x.indisvalid,
       x.indisready,
       x.indislive,
       pg_get_indexdef(x.indexrelid) AS indexdef,
       pg_get_expr(x.indpred, x.indrelid) AS predicate
FROM pg_class i
JOIN pg_namespace n ON n.oid = i.relnamespace
JOIN pg_index x ON x.indexrelid = i.oid
WHERE n.nspname = 'public'
  AND x.indrelid = to_regclass('public.payment_events')
  AND i.relname IN (
    'payment_events_success_payment_once',
    'payment_events_success_webhook_idx'
  )
ORDER BY i.relname;
```

Resultado esperado:

| Índice | Definición esperada |
|---|---|
| `payment_events_success_payment_once` | UNIQUE sobre `payment_id`, parcial `WHERE event_type = 'success' AND payment_id IS NOT NULL` |
| `payment_events_success_webhook_idx` | no único sobre `(payment_id, event_type, status, (metadata->>'source'))`, parcial `WHERE event_type = 'success' AND status = 'completed' AND payment_id IS NOT NULL` |

PASS: ambos existen, son válidos, están ready/live y su definición coincide. `payment_events_success_payment_once` debe ser único; `payment_events_success_webhook_idx` no.

FAIL: falta uno, una definición es más débil, el índice no es único donde debe serlo, está inválido o pertenece a otra tabla. No usar `IF NOT EXISTS` como corrección. Detenerse y reconciliar con una migración nueva revisada.

Fuente: `20261127120000_phase2f_integrity_compatibility.sql`, `20261128120000_phase2f_integrity_enforcement.sql`.

### 4.6 Consulta 2.5 — Triggers de `payment_events`

```sql
SELECT t.tgname,
       p.proname AS trigger_function,
       pg_get_function_identity_arguments(p.oid) AS function_args,
       t.tgenabled,
       pg_get_triggerdef(t.oid) AS definition
FROM pg_trigger t
JOIN pg_class c ON c.oid = t.tgrelid
JOIN pg_namespace n ON n.oid = c.relnamespace
JOIN pg_proc p ON p.oid = t.tgfoid
WHERE n.nspname = 'public'
  AND c.relname = 'payment_events'
  AND NOT t.tgisinternal
ORDER BY t.tgname;
```

Resultado esperado:

| Trigger | Timing / evento | Función |
|---|---|---|
| `zz_confirm_payment_from_event` | `AFTER INSERT` | `zz_confirm_payment_from_event()` |
| `zz_guard_payment_events_insert` | `BEFORE INSERT` | `zz_guard_payment_events_insert()` |
| `zz_protect_canonical_payment_events` | `BEFORE UPDATE OR DELETE` | `zz_protect_canonical_payment_events()` |

PASS: los tres existen, apuntan a la función correcta y están habilitados. Registrar triggers adicionales.

FAIL: falta uno, está deshabilitado, apunta a otra función o difiere. Detenerse.

Fuente: `20261125120000_phase2f_payout_eligibility.sql`, `20261128120000_phase2f_integrity_enforcement.sql`.

### 4.7 Consulta 2.6 — Duplicados históricos de success por `payment_id`

```sql
SELECT payment_id, count(*) AS rows
FROM public.payment_events
WHERE event_type = 'success'
  AND payment_id IS NOT NULL
GROUP BY payment_id
HAVING count(*) > 1
ORDER BY rows DESC, payment_id
LIMIT 50;
```

Resultado esperado: **cero filas**.

PASS: cero filas. El índice único puede crearse sin conflicto sobre los datos actuales.

FAIL/BLOCKED: cualquier fila. `payment_events_success_payment_once` no puede existir o no cubre esos datos. No borrar, fusionar ni reescribir eventos. Detenerse y reconciliar manualmente con evidencia del proveedor y una migración revisada.

### 4.8 Consulta 2.7 — Compatibilidad de la FK `appointment_id` con el bootstrap opt-in

```sql
WITH fk AS (
  SELECT con.oid, con.conname, con.convalidated, con.conkey, con.confkey,
         con.confrelid, con.confdeltype, con.confupdtype, con.confmatchtype
  FROM pg_constraint con
  JOIN pg_attribute a
    ON a.attrelid = con.conrelid
   AND a.attnum = ANY (con.conkey)
  WHERE con.conrelid = to_regclass('public.payment_events')
    AND con.contype = 'f'
    AND a.attname = 'appointment_id'
)
SELECT fk.conname,
       fk.convalidated,
       fk.confrelid = to_regclass('public.appointments') AS target_is_public_appointments,
       fk.confrelid::regclass::text AS target_table,
       pg_get_constraintdef(fk.oid) AS definition,
       array_length(fk.conkey, 1) AS source_columns,
       array_length(fk.confkey, 1) AS target_columns,
       src.attname AS source_column,
       format_type(src.atttypid, src.atttypmod) AS source_type,
       src_col.is_nullable AS source_nullable,
       tgt.attname AS target_column,
       format_type(tgt.atttypid, tgt.atttypmod) AS target_type,
       fk.confmatchtype,
       fk.confdeltype,
       fk.confupdtype,
       EXISTS (
         SELECT 1
         FROM pg_index i
         JOIN pg_attribute ia
           ON ia.attrelid = i.indrelid
          AND ia.attnum = i.indkey[0]
         WHERE i.indrelid = fk.confrelid
           AND i.indisunique
           AND i.indisvalid
           AND i.indnkeyatts = 1
           AND ia.attnum = fk.confkey[1]
           AND ia.attname = 'id'
       ) AS target_id_unique
FROM fk
LEFT JOIN pg_attribute src
  ON src.attrelid = to_regclass('public.payment_events')
 AND src.attnum = fk.conkey[1]
LEFT JOIN pg_attribute tgt
  ON tgt.attrelid = fk.confrelid
 AND tgt.attnum = fk.confkey[1]
LEFT JOIN information_schema.columns src_col
  ON src_col.table_schema = 'public'
 AND src_col.table_name = 'payment_events'
 AND src_col.column_name = 'appointment_id'
ORDER BY fk.conname;
```

Interpretación:

- **Cero filas:** no hay FK sobre `appointment_id`. Es compatible con D-013 original; el bootstrap opt-in se comportaría igual que D-013.
- **Una fila:** solo es PASS si cumple **todas** estas condiciones:
  - `convalidated = true`;
  - `target_is_public_appointments = true`;
  - `source_columns = 1` y `target_columns = 1`;
  - `source_column = 'appointment_id'`, `source_type = 'uuid'`, `source_nullable = 'YES'`;
  - `target_column = 'id'`, `target_type = 'uuid'`;
  - `target_id_unique = true`;
  - `confmatchtype = 's'`;
  - `confdeltype` y `confupdtype` pertenecen a `('a','r','c','n','d')`.
- **Más de una fila:** FAIL; `appointment_id` tiene múltiples FKs.
- Cualquier desviación de la fila única: FAIL/BLOCKED.

PASS G2.7: cero filas, o exactamente una fila que cumpla el contrato anterior. Registrar `definition`, tabla destino, columnas, tipos, nulabilidad, acciones y unicidad. Este PASS solo indica que el bootstrap opt-in **sería** compatible; no autoriza aplicarlo ni modifica la FK.

FAIL/BLOCKED G2.7: más de una FK, FK no validada, tabla/columna/tipo distinto, destino sin unicidad/PK, `MATCH` distinto de SIMPLE o acción no estándar. No eliminar ni alterar la FK desde el preflight.

Fuente: `supabase/bootstrap/20261204130000_payment_events_fk_compatibility_bootstrap.sql`; evidencia de producción del preflight anterior.

### 4.9 Criterio G2

G2 es PASS solo si 2.1 a 2.7 cumplen. G2 no autoriza a usar el bootstrap local ni el bootstrap opt-in en producción. Si la estructura real difiere del contrato, el resultado es BLOCKED hasta una decisión arquitectónica separada.

---

## 5. G3 — Duplicados históricos de gateway

### 5.1 Objetivo

Confirmar que `payments.payment_gateway_id`, normalizado con `btrim`, no identifica más de una fila **y** que existen datos reales no vacíos para probar la unicidad. v4 falla con `PAYMENT_GATEWAY_ID_DUPLICATE` si hay duplicados y no modifica datos.

### 5.2 Consulta 3.1 — Duplicados normalizados

```sql
SELECT btrim(payment_gateway_id) AS normalized_gateway_id,
       count(*) AS rows
FROM public.payments
WHERE payment_gateway_id IS NOT NULL
  AND btrim(payment_gateway_id) <> ''
GROUP BY btrim(payment_gateway_id)
HAVING count(*) > 1
ORDER BY rows DESC, normalized_gateway_id
LIMIT 50;
```

Resultado esperado: **cero filas**.

PASS de duplicados: cero filas. Este resultado **no basta** para declarar G3 PASS; debe combinarse con `nonempty_ids > 0` en 3.2.

FAIL/BLOCKED: cualquier fila. No eliminar, fusionar ni reescribir pagos. No “limpiar” IDs desde este procedimiento. Detenerse y reconciliar manualmente con evidencia de Mercado Pago y una migración revisada.

### 5.3 Consulta 3.2 — Contexto de valores nulos, vacíos y no vacíos

```sql
SELECT count(*) FILTER (WHERE payment_gateway_id IS NULL) AS null_ids,
       count(*) FILTER (
         WHERE payment_gateway_id IS NOT NULL
           AND btrim(payment_gateway_id) = ''
       ) AS blank_ids,
       count(*) FILTER (
         WHERE payment_gateway_id IS NOT NULL
           AND btrim(payment_gateway_id) <> ''
       ) AS nonempty_ids
FROM public.payments;
```

Uso: contexto y evidencia. Los valores nulos y vacíos están permitidos por el índice parcial; no son duplicados por sí mismos. Si aparecen IDs con espacios, `btrim` los normaliza y la consulta 3.1 decide.

Criterio de no vacuidad:

- `nonempty_ids > 0`: hay al menos un ID real; 3.1 puede aportar evidencia de unicidad.
- `nonempty_ids = 0`: el resultado de 3.1 es **vacuo**. Aunque devuelva cero filas, G3 queda **BLOCKED**, no PASS. No se puede afirmar unicidad real ni usar este resultado como prueba de que v4 es seguro con datos de gateway.

### 5.4 Consulta 3.3 — Detalle solo si 3.1 falla

No ejecutar como parte del PASS. Si 3.1 devuelve filas, un operador autorizado puede obtener el detalle en evidencia restringida:

```sql
SELECT btrim(payment_gateway_id) AS normalized_gateway_id,
       array_agg(id ORDER BY id) AS payment_ids,
       count(*) AS rows
FROM public.payments
WHERE payment_gateway_id IS NOT NULL
  AND btrim(payment_gateway_id) <> ''
GROUP BY btrim(payment_gateway_id)
HAVING count(*) > 1
ORDER BY rows DESC, normalized_gateway_id
LIMIT 20;
```

Este detalle es confidencial. No usarlo para modificar datos.

### 5.5 Consulta 3.4 — Estado actual de elegibilidad y cola

```sql
SELECT
  count(*) FILTER (WHERE payout_eligible IS TRUE) AS eligible_total,
  count(*) FILTER (WHERE payout_eligible IS TRUE AND payout_status = 'pending') AS eligible_pending,
  count(*) FILTER (WHERE payout_eligible IS TRUE AND payout_status = 'processing') AS eligible_processing,
  count(*) FILTER (WHERE payout_eligible IS TRUE AND payout_status = 'completed') AS eligible_completed,
  count(*) FILTER (WHERE payout_eligible IS NULL) AS null_eligible,
  count(*) FILTER (WHERE payout_status IS NULL) AS null_payout_status
FROM public.payments;
```

Interpretación:

- `eligible_pending` debe ser **0** para G3 PASS. Cualquier fila elegible pendiente deja la cola en **BLOCKED** hasta revisión manual y autorización separada; no se paga ni se modifica desde este procedimiento.
- `eligible_processing` distinto de 0 también es **BLOCKED**: hay un payout en curso o un estado ambiguo que debe resolverse antes de v4.
- `null_eligible > 0` o `null_payout_status > 0` es **INCONCLUSIVE/BLOCKED**; no se puede clasificar la cola con certeza.
- `eligible_completed` se registra como contexto; no autoriza pagos ni demuestra corrección histórica.

### 5.6 Consulta 3.5 — Detalle mínimo de la cola elegible

Ejecutar solo si 3.4 devuelve `eligible_pending > 0` o `eligible_processing > 0`. Retener en evidencia restringida; no modificar filas.

```sql
SELECT payout_status,
       count(*) AS rows,
       min(created_at) AS oldest_created_at,
       max(created_at) AS newest_created_at,
       sum(COALESCE(lawyer_amount, 0)) AS lawyer_amount_total
FROM public.payments
WHERE payout_eligible IS TRUE
GROUP BY payout_status
ORDER BY payout_status;
```

Si el detalle no permite determinar el estado de una fila, o hay estados no reconocidos, el resultado es **INCONCLUSIVE/BLOCKED**. No usar este detalle para pagar, borrar, fusionar ni “limpiar” datos.

### 5.7 Criterio G3

G3 es PASS solo si se cumplen **todas** las condiciones:

1. 3.1 devuelve cero filas;
2. 3.2 devuelve `nonempty_ids > 0`;
3. 3.4 devuelve `eligible_pending = 0` y `eligible_processing = 0`;
4. 3.4 devuelve `null_eligible = 0` y `null_payout_status = 0`.

Si 3.1 devuelve cero filas pero `nonempty_ids = 0`, G3 es **BLOCKED (vacuo)**. Si la cola elegible no está vacía o el estado es ambiguo, G3 es **BLOCKED**, no PASS. No hay excepción por “duplicados benignos” ni por “no hay datos todavía”. v4 puede crear el índice sobre una tabla sin IDs, pero eso no demuestra unicidad con datos reales. Repetir G3 después de v4 y mantener el mismo criterio de no vacuidad y cola vacía.

---

## 6. G4 — Definición y validez real de `payments_payment_gateway_id_unique`

### 6.1 Objetivo

Detectar un índice homónimo ausente, débil, inválido o perteneciente a otra tabla antes de v4. v4 crea el índice si no existe y luego falla cerrado con `PAYMENTS_GATEWAY_UNIQUE_INDEX_INVALID` si el índice homónimo no es único, no es válido o no contiene la definición esperada.

Intención exacta de v4:

```text
UNIQUE INDEX payments_payment_gateway_id_unique
ON public.payments (btrim(payment_gateway_id))
WHERE payment_gateway_id IS NOT NULL
  AND btrim(payment_gateway_id) <> '';
```

### 6.2 Consulta 4.1 — Relación con el nombre exacto

```sql
SELECT c.oid,
       n.nspname,
       c.relname,
       c.relkind
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public'
  AND c.relname = 'payments_payment_gateway_id_unique';
```

Interpretación:

- **Cero filas:** no existe la relación. En pre-v4 es aceptable solo si no hay ningún objeto homónimo; v4 la creará.
- **Una fila con `relkind = 'i'`:** es un índice; continuar con 4.2.
- **Cualquier otro `relkind`:** existe un objeto homónimo que no es un índice. FAIL; v4 no puede crear el índice y el guard falla cerrado.

### 6.3 Consulta 4.2 — Definición, tabla y validez

```sql
SELECT i.relname AS index_name,
       tn.nspname AS table_schema,
       t.relname AS table_name,
       x.indisunique,
       x.indisvalid,
       x.indisready,
       x.indislive,
       x.indisprimary,
       x.indisexclusion,
       x.indnkeyatts,
       x.indnatts,
       x.indexprs IS NOT NULL AS has_expressions,
       x.indpred IS NOT NULL AS has_predicate,
       pg_get_indexdef(x.indexrelid) AS indexdef,
       pg_get_expr(x.indexprs, x.indrelid) AS expressions,
       pg_get_expr(x.indpred, x.indrelid) AS predicate
FROM pg_class i
JOIN pg_namespace n ON n.oid = i.relnamespace
JOIN pg_index x ON x.indexrelid = i.oid
JOIN pg_class t ON t.oid = x.indrelid
JOIN pg_namespace tn ON tn.oid = t.relnamespace
WHERE n.nspname = 'public'
  AND i.relname = 'payments_payment_gateway_id_unique';
```

Resultado esperado si el índice existe:

| Campo | Valor esperado |
|---|---|
| `table_schema` | `public` |
| `table_name` | `payments` |
| `indisunique` | `true` |
| `indisvalid` | `true` |
| `indisready` | `true` |
| `indislive` | `true` |
| `indisprimary` | `false` |
| `indisexclusion` | `false` |
| `indnkeyatts` | `1` |
| `indnatts` | `1` |
| `has_expressions` | `true` |
| `has_predicate` | `true` |
| expresión indexada | `btrim(payment_gateway_id)` |
| predicado | `payment_gateway_id IS NOT NULL AND btrim(payment_gateway_id) <> ''` |

PASS pre-v4:

- 4.1 devuelve cero filas; o
- 4.2 devuelve una fila que cumple exactamente la tabla, unicidad, validez, readiness/liveness, expresión y predicado esperados.

PASS post-v4: 4.2 debe devolver exactamente una fila con todos los valores esperados, incluidos `indnkeyatts = 1`, `indnatts = 1`, `has_expressions = true`, `has_predicate = true` y `indisprimary = false`. La ausencia post-v4 es FAIL.

FAIL/BLOCKED:

- el índice existe en otra tabla;
- no es único;
- `indisvalid`, `indisready` o `indislive` es false;
- `indnkeyatts` o `indnatts` no es `1`;
- no es un índice de expresión o no tiene predicado parcial;
- indexa otra expresión, por ejemplo `payment_gateway_id` sin `btrim`;
- el predicado permite nulos o vacíos, o es más amplio;
- existe un objeto homónimo que no es índice;
- la definición es más débil que la intención de v4.

No ejecutar `DROP INDEX`, `ALTER INDEX`, `REINDEX` ni renombrar desde este procedimiento. v4 fallará; la corrección requiere una migración nueva revisada y autorizada.

Nota: este preflight es más estricto que el guard de v4 porque también exige que el índice pertenezca a `public.payments`. El guard de v4 busca por nombre; un índice homónimo en otra tabla no debe aceptarse como PASS.

### 6.4 Contrato post-v4 y relación con G3

Después de aplicar v4 en una ventana autorizada:

1. Repetir G3 completo, incluida 3.2. G3 post-v4 solo es PASS si 3.1 devuelve cero filas **y** `nonempty_ids > 0`.
2. Repetir 4.1 y 4.2. La ausencia del índice es FAIL; un índice débil, inválido o en otra tabla es FAIL.
3. Retener la definición exacta `pg_get_indexdef`, expresión y predicado, además de los flags de validez.
4. No declarar G4 PASS post-v4 si G3 sigue vacuo. El índice puede existir, pero no hay evidencia empírica de unicidad con datos reales.

---

## 7. Secuencia de ejecución del preflight

1. Confirmar que `weekly-payouts` está suspendido y que no se reactivará durante la ventana.
2. Ejecutar **G0** local: commits esperados, hashes de D-013/migración/bootstrap y ausencia de cambios en D-013. Si falla, detenerse.
3. Preparar el rol de auditoría de mínimo privilegio, almacenamiento restringido de evidencia y verificar sus atributos. Si no es least-privilege, **BLOCKED**.
4. Ejecutar G1 en una transacción read-only. Guardar salida y decidir PASS/FAIL/BLOCKED. Incluir 1.5, 1.6 y 1.7.
5. Ejecutar G2 en una transacción read-only. Guardar la estructura real, la FK y decidir. Incluir 2.7.
6. Ejecutar G3 en una transacción read-only. Debe devolver cero filas **y** `nonempty_ids > 0`.
7. Ejecutar G4 en una transacción read-only. Decidir PASS pre-v4.
8. Revisar G0–G4 con un segundo revisor y registrar timestamps/SHA-256 por consulta.
9. Completar la tabla de aprobación de la sección 8.
10. Si y solo si G0–G4 pasan, emitir una autorización separada para el siguiente paso. Este documento no es esa autorización.
11. Después de aplicar v4, repetir G3 y G4 en modo post-v4, con el mismo criterio de no vacuidad, y conservar la nueva evidencia.

Nunca ejecutar v2/v3/v4, desplegar el Edge, aplicar el bootstrap opt-in o reactivar el cron como parte de este preflight.

---

## 8. Tabla de aprobación de G0 + cuatro puertas

Completar una fila por puerta. No usar “N/A” para una puerta no ejecutada; usar `BLOCKED`. G0 es local; G1–G4 son de producción.

| Puerta | Resultado (`PASS` / `FAIL` / `BLOCKED`) | Evidencia (ID o ruta) | Operador | Revisor | Fecha UTC | Notas |
|---|---|---|---|---|---|---|
| G0 — Integridad local del paquete |  |  |  |  |  |  |
| G1 — Phase 2F, policy legacy y ACL exacta |  |  |  |  |  |  |
| G2 — Estructura real de `payment_events` y FK |  |  |  |  |  |  |
| G3 — Duplicados de gateway y cola elegible (0 filas, `nonempty_ids > 0`, cola vacía) |  |  |  |  |  |  |
| G4 — Índice `payments_payment_gateway_id_unique` |  |  |  |  |  |  |

Declaración de revisión:

```text
G0 fue ejecutada localmente; G1–G4 no fueron ejecutadas en esta revisión.
La evidencia fue retenida con timestamps UTC y SHA-256 por consulta.
G3 no se declaró PASS con datos vacíos ni con cola elegible no vacía.
No se modificaron datos, esquema, migraciones, bootstraps, Edge Functions ni cron.
La autorización de despliegue es un documento separado y NO se concede aquí.
```

Firmas:

```text
Operador: ______________________  Fecha UTC: __________________
Revisor:  ______________________  Fecha UTC: __________________
```

---

## 9. Mapa consulta → fuente

| Consulta / gate | Objeto verificado | Fuente local |
|---|---|---|
| G0 | Integridad de D-013 y artefactos | Commits `5683df1`, `69e2dfb`, `6590914`; hashes de D-013, migración ACL y bootstrap opt-in |
| 1.1 | Columnas de `payments` | `20261125110000_payments_payment_gateway_id.sql`; `20261125120000_phase2f_payout_eligibility.sql` |
| 1.2 | `payments_payout_eligible_guard` | `20261125120000_phase2f_payout_eligibility.sql`; `20261128120000_phase2f_integrity_enforcement.sql` |
| 1.3 | Triggers de `payments` | `20261125120000_phase2f_payout_eligibility.sql`; `20261128120000_phase2f_integrity_enforcement.sql` |
| 1.4 | Funciones Phase 2F y `security_platform_admin()` | `20260915000000_authorization_lockdown.sql`; `20261125120000`; `20261127120000`; `20261128120000` |
| 1.5 | RLS, policy admin y ACL | `20261125090000_phase2f_payment_events_jwt_admin_policy.sql`; `20261125100000_phase2f_payment_events_privilege_hotfix.sql`; `20261128120000`; `20261204120000` |
| 1.6 | Ausencia de policy legacy de auto-lectura | `20261204120000_phase2f_production_acl_reconciliation.sql` |
| 1.7 | Ausencia de privilegios peligrosos de `service_role` | `20261204120000_phase2f_production_acl_reconciliation.sql` |
| 2.1 | Columnas reales de `payment_events` | Contrato del bootstrap local `20261125080000` (referencia, no autoridad histórica) |
| 2.2 | PK, constraints y RLS | Bootstrap local; `20261125120000`; `20261128120000` |
| 2.3 | `payment_events_success_source_guard` | `20261128120000_phase2f_integrity_enforcement.sql` |
| 2.4 | Índices de `payment_events` | `20261127120000_phase2f_integrity_compatibility.sql`; `20261128120000` |
| 2.5 | Triggers de `payment_events` | `20261125120000`; `20261128120000` |
| 2.6 | Duplicados success por `payment_id` | `20261127120000_phase2f_integrity_compatibility.sql` |
| 2.7 | Compatibilidad FK `appointment_id` | `20261204130000_payment_events_fk_compatibility_bootstrap.sql` |
| 3.1 | Duplicados de gateway | `20261202120000_payout_gateway_uniqueness_and_immutability.sql` |
| 3.2 | Contexto y no vacuidad de gateway | `20261202120000` |
| 4.1 / 4.2 | Índice único de gateway pre/post-v4 | `20261202120000` |

---

## 10. Interpretación de resultados inesperados

### 10.1 Falta un objeto de Phase 2F

Resultado: **FAIL/BLOCKED**. No crear el objeto manualmente. No asumir que una migración “probablemente” se aplicó. Revisar el historial de migraciones, la ventana de despliegue y una migración nueva revisada. Mantener el cron suspendido.

### 10.2 `payment_events` existe pero no coincide con el contrato

Resultado: **BLOCKED**. No aplicar el bootstrap D-013 ni el bootstrap opt-in en producción sin autorización específica. No inventar columnas, defaults, FKs ni tipos. Escalar a revisión arquitectónica. La instalación limpia y la reproducibilidad siguen bloqueadas por D-012.

### 10.3 El índice de `payment_events` tiene el nombre correcto pero otra definición

Resultado: **FAIL**. `IF NOT EXISTS` no corrige una definición homónima. No aplicar 2F-2a. Reconciliar en una migración nueva: verificar duplicados, crear un índice nuevo con nombre temporal, validarlo, retirar el viejo, renombrar y registrar todo. No ejecutar esa estrategia sin autorización.

### 10.4 Hay duplicados de gateway

Resultado: **FAIL**. No borrar, fusionar, actualizar ni truncar pagos. v4 fallará con `PAYMENT_GATEWAY_ID_DUPLICATE`. Reconciliar manualmente con evidencia del proveedor, IDs de pago y aprobación financiera. No convertir el duplicado en “esperado” sin revisión.

### 10.5 El índice de gateway es más débil o inválido

Resultado: **FAIL**. v4 fallará con `PAYMENTS_GATEWAY_UNIQUE_INDEX_INVALID`. No “arreglar” con `DROP INDEX` o `REINDEX` no revisado. Documentar el índice real, su tabla, expresión, predicado y validez; preparar una migración correctiva revisada.

### 10.6 El índice de gateway no existe antes de v4

Resultado: **PASS pre-v4** solo si 4.1 confirma que no hay ningún objeto homónimo y G3 es PASS (cero duplicados **y** `nonempty_ids > 0`). v4 lo creará. Después de v4, la ausencia es FAIL.

### 10.7 Hay triggers, policies o grants adicionales

Resultado: registrar y revisar. Un trigger adicional que escriba en `payments` o `payment_events`, una policy adicional que permita SELECT/ALL a otros roles, o un grant de escritura cliente es **FAIL** hasta revisión. Un trigger de auditoría no relacionado puede ser aceptable si no altera el contrato, pero debe quedar documentado.

### 10.8 Sigue existiendo `Users can view their own payment events`

Resultado: **FAIL**. La migración `20261204120000` debe eliminarla por nombre exacto. No compensar con `REVOKE` de `authenticated`, no crear una policy equivalente y no declarar G1 PASS. Detenerse y revisar la aplicación de la migración ACL.

### 10.9 La ACL no coincide con la matriz exacta

Resultado: **FAIL**. La matriz permitida es `PUBLIC`: ninguno; `anon`: ninguno; `authenticated`: `SELECT`; `service_role`: `SELECT`, `INSERT`. Cualquier privilegio adicional, incluido `REFERENCES`, `TRIGGER` o `MAINTAIN` para `service_role`, bloquea G1. No conceder ni revocar privilegios manualmente desde el preflight.

### 10.10 La FK de `appointment_id` no cumple el contrato del bootstrap opt-in

Resultado: **FAIL/BLOCKED**. No eliminar ni alterar la FK. Registrar tabla, columnas, tipos, nulabilidad, validación, `MATCH` y acciones. Si la FK es válida y apunta a `public.appointments(id)`, el bootstrap opt-in sería compatible; si no, se requiere una decisión arquitectónica separada. El preflight no autoriza aplicar el bootstrap.

### 10.11 D-013 cambió o no coincide con el hash esperado

Resultado: **BLOCKED**. G0 falla. No ejecutar G1–G4 hasta restaurar el paquete autorizado o explicar el cambio en una revisión separada. No modificar D-013 para “hacerlo pasar”.

### 10.12 G3 devuelve cero duplicados pero `nonempty_ids = 0`

Resultado: **BLOCKED (vacuo)**. No es PASS y no demuestra unicidad con datos reales. v4 puede crear el índice, pero la evidencia empírica queda pendiente. No declarar producción READY ni autorizar activación de pagos por este resultado.

### 10.13 El índice post-v4 existe pero no cumple el contrato exacto

Resultado: **FAIL**. No ejecutar `DROP INDEX`, `REINDEX` ni “arreglar” manualmente. Documentar `pg_get_indexdef`, expresión, predicado, `indnkeyatts`, `indnatts` y flags de validez; preparar una migración correctiva revisada. Si G3 sigue vacuo, G4 post-v4 tampoco puede declararse PASS con evidencia real.

---

## 11. Qué no prueba este preflight

- No prueba que `payment_events` tenga un `CREATE TABLE` histórico correcto.
- No desbloquea D-012 ni la instalación limpia.
- No autoriza el bootstrap D-013 ni el bootstrap opt-in en producción.
- No convierte la compatibilidad de la FK en autorización para aplicar el bootstrap opt-in.
- No prueba la autenticidad del webhook ni la correctness de eventos históricos.
- No prueba que los pagos históricos sean pagables.
- No prueba que los claims estén alineados; v4 tiene sus propios preflight de bridge, claim e identidad.
- No prueba que `appointments`, `profiles.user_id` o `mercadopago_accounts` estén listos.
- No prueba que el Edge v3 esté desplegado o sea correcto en producción.
- No prueba que el cron esté suspendido; eso requiere verificación operativa separada.
- No prueba unicidad real de gateway si G3 es vacuo (`nonempty_ids = 0`).
- No autoriza transferencias, activación de cron ni despliegue.

---

## 12. Bloqueos conocidos y estado

- **D-012:** `payment_events` histórico es **DDL NOT RECOVERABLE**.
- **D-013:** bootstrap operativo local, no histórico, no aplicado en producción; hash local verificado en G0.
- **Bootstrap opt-in:** compatible con una FK válida según pruebas locales, no aplicado en producción y no autorizado por este documento.
- **Migración ACL:** `20261204120000` validada localmente, no aplicada en producción.
- **Producción no verificada:** este documento no consultó Supabase ni producción.
- **Preflight anterior:** G1 FAIL, G2 FAIL, G3 reportado como PASS con resultado vacuo, G4 PASS pre-v4. Ese resultado vacuo no se acepta como evidencia de unicidad real.
- **G4 post-v4:** pendiente de ejecución en una ventana autorizada.
- **`appointments`, `profiles.user_id`, `mercadopago_accounts`:** dependencias no completamente versionadas; fuera de G1–G4.
- **`weekly-payouts`:** debe permanecer suspendido hasta autorización explícita.
- **Edge y RPC:** no desplegados en producción; v2/v3/v4 no aplicadas.

---

## 13. Dictamen

Este preflight es un procedimiento de descubrimiento y control, no una declaración de readiness. G0 debe pasar localmente y G1–G4 deben ejecutarse en producción con un rol de auditoría de mínimo privilegio, evidencia retenida con timestamps y SHA-256, y revisión dual.

**Estado del documento:** `SECOND PREFLIGHT DOCUMENTATION READY`.

**Estado de producción:** **BLOCKED — NOT READY**. Producción no fue verificada; Payouts V3 no está autorizado; `weekly-payouts` debe seguir suspendido. Este documento no autoriza aplicar migraciones, bootstraps, Edge, cron ni pagos.
