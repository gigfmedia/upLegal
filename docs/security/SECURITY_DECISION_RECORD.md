# Security Decision Record — LegalUp

**Clasificación:** interno y confidencial  
**Fecha:** 3 de diciembre de 2026; actualización 9 de diciembre de 2026; forward JWT preparada: 10 de diciembre de 2026; **aplicación autorizada y verificada: 10 de diciembre de 2026**<br>
**Versión:** 1.7 — cierre de Phase 2F, B1.1, enforcement, ACL y serie payout; ledger 131<br>
**Alcance:** decisiones de seguridad y estado de contención financiera desde Fase 1 hasta Fase 2F  
**Naturaleza:** documento de decisión. Registra la ventana autorizada del 10 dic 2026 y sus verificaciones; no reemplaza el runbook operativo.

> **Actualización de estado:** `8db8e89` es un commit local de otra rama y **no es ancestro de `HEAD`**. `2F-2a`/`2F-2b` fueron publicadas en `6590914` y modificadas localmente (btrim) en `be977ee`; el handler está en `be977ee`, el gateway y v2/v3 en `d1f27d5`, y v4 en `1e75f79`. Resultados locales posteriores: **149 PASS** (59 en 6 archivos Phase 2F/webhook/gateway/elegibilidad + 90 en payouts/integridad/concurrencia), incluido PostgreSQL 17. La forward JWT agregó **11/11 PASS** en PGlite. Las cifras históricas 70/70 y 32/32 quedan superadas.
>
> **Publicación local:** commits `d1f27d5` (Edge v3, v2/v3 y gateway), `1e75f79` (v4), `be977ee` (btrim) y el commit documental de este paquete.
>
> **Preflight de producción (9 dic 2026):** verificación read-only confirmó `20261125100000` **aplicada con drift de statements**, `20261125120000` **aplicada** y `20261127120000` **aplicada**. En ese momento seguían pendientes `20261125090000`, `20261125110000` y `20261128120000`; la ventana del 10 dic las resolvió. **No reaplicar ninguna versión registrada.** Ver D-014, D-015 y §5.7.
>
> **Cierre de producción (10 dic 2026):** con autorización explícita y backup lógico previo, se aplicaron y registraron `20261113000000` (B1.1), `20261125110000` (gateway), `20261210120000` (forward JWT), `20261128120000` (enforcement), `20261204120000` (ACL) y la serie payout `20261130120000`→`20261201120000`→`20261202120000`. `20261125090000` se reconcilió como **SUPERSEDED_BY_FORWARD**. Ledger remoto: **131** filas; `supabase migration list` muestra Local=Remote. No se usó `db push`; no se hizo backfill; no se activaron payouts ni se desplegó el Edge. Ver D-014, D-015 y §5.7.

---

## 1. Propósito

Consolidar en un solo registro:

- los hallazgos que motivaron la contención;
- qué se decidió en cada fase;
- qué está versionado en Git y qué está aplicado en producción;
- qué sigue bloqueado;
- qué autorizaciones faltan antes de habilitar pagos o payouts;
- qué afirmaciones son históricas y ya no deben presentarse como estado actual.

Este documento se basa en evidencia documental, en el estado del repositorio y en las consultas administrativas read-only/ventana de aplicación documentadas en §5.7. No se ejecutó una prueba de aceptación con JWT admin real ni una transferencia de payout; esas validaciones siguen separadas.

---

## 2. Veredicto ejecutivo

**Veredicto: NO APTO para producción sin contención, migraciones verificadas y autorización explícita.**

La conclusión principal no es una fuga de datos: es la posibilidad de **fraude financiero directo** por creación de pagos y ejecución de payouts sin evidencia canónica suficiente.

Estado del incidente:

- Exposición técnica: **confirmada** en los documentos de Fase 1.
- Acceso no autorizado o exfiltración: **indeterminable**; no hay evidencia concluyente, pero tampoco es posible descartarlo.
- Fraude ejecutado: **sin evidencia documentada**; el vector existía y debe tratarse como riesgo abierto.
- `payout_logs=0` **no demuestra** que no existan pagos o transferencias históricas.

Formulación defendible: **“no tenemos evidencia de acceso no autorizado; no podemos descartarlo”**. No usar “no hubo incidente” ni “no se filtró nada”.

---

## 3. Clasificación de estados

| Estado | Significado |
|---|---|
| **Aplicado en producción** | Verificado en el entorno productivo. No se asume por estar en Git. |
| **Versionado en Git** | Existe como migración o código en el repositorio, pero no consta aplicado/desplegado. |
| **Probado localmente** | Hay resultados de tests locales; no sustituye staging ni producción. |
| **Pendiente** | Requiere implementación, verificación o autorización. |
| **Histórico** | Afirmación válida en la fecha del documento fuente; puede no representar el estado actual. |
| **No verificado** | No hay evidencia suficiente para afirmar el estado. |

Regla: una migración versionada no es una migración aplicada. Un test local no es una validación de producción. Un documento histórico no es un estado actual.

---

## 4. Decisiones

### D-001 — Tratar Fase 1 como bloqueante de producción

**Decisión:** mantener el veredicto **NO APTO** hasta cerrar los vectores críticos de pagos, documentos y PII.

**Razón:** los hallazgos P0 permitían creación de pagos arbitrarios, exposición de documentos y lectura de perfiles con PII por `anon`.

**Estado:** vigente.

### D-002 — Mantener el cron de payouts suspendido

**Decisión:** no reactivar, eliminar ni modificar `weekly-payouts` mientras no se cumplan las condiciones de D-004 y D-005.

**Razón:** el payout desplegado no valida elegibilidad canónica y el esquema productivo no soporta el Edge endurecido.

**Estado:** el usuario confirma cron suspendido. Los documentos de Fase 2E/2B/2 lo registraban históricamente activo; esas afirmaciones son **históricas** y no deben usarse como estado actual.

**Restricción:** no eliminar ni modificar el job sin preservar evidencia. Si se suspendió con `alter_job`, el comando y el secreto embebido pueden seguir existiendo; verificar y rotar por separado.

### D-003 — No desplegar el Edge de payouts endurecido todavía

**Decisión:** no desplegar `process-weekly-payouts` hasta completar la revalidación pre-aplicación, aplicar y verificar las migraciones de elegibilidad e integridad de Fase 2F, respaldar datos y autorizar la ventana.

**Razón:** el código local espera columnas que no existen en producción (`payout_eligible`, `confirmed_at`, `confirmation_source`, `payment_gateway_id`) y el esquema desplegado no tiene `payments.lawyer_user_id` ni la columna de token de Mercado Pago en perfiles.

**Estado:** vigente. La versión desplegada documentada es la v27, incompatible con el código local endurecido.

### D-004 — Fase 2E aplicada; Fase 2F parcialmente aplicada; no reaplicar sin reconciliación

**Decisión:** Fase 2E está aplicada en producción; no reaplicarla. Fase 2F quedó **cerrada el 10 dic 2026**: `20261125100000` (hotfix) figura en ledger con **drift de statements**; `20261125120000` (elegibilidad), `20261127120000` (compatibilidad), `20261128120000` (enforcement), `20261204120000` (ACL), `20261125110000` (gateway) y la forward `20261210120000` están aplicadas. `20261125090000` quedó **SUPERSEDED_BY_FORWARD**. **No reaplicar ninguna versión registrada.** Mantener `weekly-payouts` suspendido y payouts deshabilitados.

**Razón:** Fase 2E fue aplicada con SHA autorizado/aplicado `2f0418020ca44d59402f801d8e59a761a853f02937ee7e3d3aaf88b0b9923d2d`, versión remota `20261124183450` y reconciliación en Git mediante el commit `8f79b20`. La verificación read-only de Phase 2F confirmó los objetos de elegibilidad/compatibilidad y los privilegios efectivos, pero también que el hotfix se aplicó sobre policies legacy de `profiles`, no sobre la policy JWT del archivo actual. `supabase migration list` solo compara versiones, no statements.

**Estado:** Fase 2E aplicada. Phase 2F: `20261125100000` **APPLIED_WITH_STATEMENT_DRIFT**; el resto de la ventana **APPLIED**; `20261125090000` **SUPERSEDED_BY_FORWARD**. En producción hay 2 policies en `payment_events` (`service_role` ALL y `payment_events_admin_select`), 6 legacy retiradas; `service_role` conserva solo `INSERT,SELECT`. Invariantes: sin backfill, cinco pagos intactos y `payout_eligible=false` para históricos. `payment_events` histórico sigue clasificado como **DDL NOT RECOVERABLE** (D-012); la reproducibilidad completa y la instalación limpia están bloqueadas.

### D-005 — No habilitar payouts automáticos ni manuales sin evidencia canónica

**Decisión:** ningún pago histórico se vuelve elegible por el solo hecho de aplicar la migración. No hacer backfill sin evidencia de Mercado Pago y aprobación separada.

**Razón:** las migraciones Fase 2F son aditivas y no hacen backfill; todas las filas históricas quedan `payout_eligible=false`.

**Estado:** vigente.

### D-006 — No usar el trigger manual de payout mientras esté roto

**Decisión:** no usar `/api/admin/trigger-payout` hasta corregir la autenticación.

**Razón:** el endpoint envía `Authorization`, pero la función exige `x-cron-secret`; responde 401. No debe intentarse “hacerlo funcionar” saltándose el control.

**Estado:** vigente.

### D-007 — No afirmar aislamiento legacy completo

**Decisión:** describir el estado legacy como **inventariado y parcialmente contenido**, nunca como “aislado”.

**Razón:** Fase 2E inventarió y propuso, pero no modificó componentes legacy ni bloqueó flujos en producción. Fase 2F no modifica legacy; solo agrega controles de elegibilidad e integridad en base de datos.

**Estado:** vigente.

### D-008 — No ejecutar los SQL 01–06 como migraciones listas

**Decisión:** no usar los borradores históricos `docs/security/sql/01`–`06` como migraciones aplicables. El directorio `docs/security/sql/` no está presente en el árbol actual; si se recupera, solo puede tratarse como referencia histórica de revisión.

**Razón:** no forman parte del historial de migraciones y no están validados para producción. Varios hallazgos históricos ya fueron corregidos en versiones posteriores.

**Estado:** vigente.

### D-009 — Preservar evidencia antes de contener

**Decisión:** ante cualquier cambio de contención, preservar snapshots de pagos, eventos, payouts, cotizaciones, bookings, cron y logs, con acceso restringido y sin exponer secretos ni PII.

**Razón:** sin evidencia no se puede reconciliar ni determinar alcance.

**Estado:** vigente.

### D-010 — Mantener este documento redactado

**Decisión:** no incluir en este registro correos, nombres, RUT, IDs de pagos/bookings/usuarios, tokens, secretos, project refs ni datos financieros identificables.

**Razón:** el registro debe poder circular internamente sin convertirse en una nueva exposición.

**Estado:** vigente.

### D-011 — Aprobar Modelo A para la integridad de Fase 2F

**Decisión:** el compromiso de `service_role` **no** forma parte del modelo de amenaza que Fase 2F debe resistir. `service_role` es una credencial privilegiada del backend con capacidad de omitir RLS; si un atacante la obtiene y ejecuta operaciones arbitrarias, ya comprometió infraestructura confiable. No se implementan Modelo B ni B-lite en esta fase.

**Alcance resistido por Fase 2F:**

| Amenaza | ¿Fase 2F la resiste? |
|---|---|
| Cliente anónimo intenta fabricar pagos | Sí |
| Usuario autenticado intenta alterar eventos financieros | Sí |
| Inserción directa no autorizada de eventos `success` | Sí |
| Proceso ordinario modifica pagos sin evidencia canónica | Sí |
| Duplicación y concurrencia de webhooks | Sí |
| Compromiso de `service_role` | **No** — riesgo residual aceptado |
| Compromiso de credenciales admin o del propietario de la BD | **No** — fuera de alcance |

**Condiciones de cierre:**

- `record_webhook_payment_event()` es una operación privilegiada; `service_role` puede invocarla directamente y puede fabricar evidencia canónica.
- Ninguna afirmación debe sugerir que PostgreSQL demuestra criptográficamente el origen Mercado Pago.
- La autenticidad del webhook se verifica en el backend mediante HMAC `x-signature` fail-closed y consulta/validación con Mercado Pago; Phase 2F no reemplaza esa verificación.
- Se mantienen las protecciones contra clientes, inserciones directas, duplicados, concurrencia e inmutabilidad de evidencia canónica.
- El compromiso de `service_role` queda registrado como riesgo residual explícito (R-15).

**Razón:** una segunda credencial o un HMAC interno no resuelven el compromiso completo del backend si ambas credenciales terminan expuestas en el mismo entorno. El costo de Modelo B no reduce el riesgo dentro del modelo de amenaza declarado.

**Estado:** aprobado por Founder. No autoriza aplicar migraciones en producción ni desplegar el Edge; esos son pasos operativos separados.

### D-012 — Declarar `payment_events` DDL NOT RECOVERABLE y bloquear su reconstrucción histórica

**Decisión:** `public.payment_events` se clasifica como **C. DDL NOT RECOVERABLE**. No existe `CREATE TABLE public.payment_events` en el historial Git investigado (319 commits, 230 blobs, 578 trees, incluidos objetos unreachable). La evidencia disponible es compatible con la hipótesis de que la tabla fue aprovisionada fuera de la cadena versionada, pero esa hipótesis **no está confirmada**. No se encontró una fuente versionada de aprovisionamiento. `src/types/supabase.ts` solo contiene una representación estructurada parcial; no es DDL histórico ni autoriza a inferir tipos, defaults, constraints, índices, ownership, grants o policies originales.

**Distinciones:** el DDL histórico es **NOT RECOVERABLE**; el bootstrap operativo D-013 es un diseño **aprobado solo para implementación local**, **no aplicado en producción**; el baseline histórico de recuperación sigue sin aprobar; el estado de producción **no fue verificado en esta tarea**.

**Consecuencia:** no se usará una reconstrucción inferida como sustituto del esquema real. Cualquier baseline histórico de recuperación será un **esquema nuevo de recuperación operativa**, explícitamente no autoritativo, y requerirá aprobación del Founder. D-013 aprobó un bootstrap operativo local para pruebas; no desbloquea clean-install. La instalación limpia y la reproducibilidad completa permanecen **BLOCKED** hasta que exista una fuente verificable del DDL original o se apruebe un baseline histórico. La coexistencia de policies admin permisivas amplía la autoridad efectiva y requiere una decisión explícita; no se presenta como solución aprobada.

**Estado:** vigente para el DDL histórico. D-013 aprueba un bootstrap operativo local explícitamente no histórico; no cambia la clasificación NOT RECOVERABLE ni desbloquea la instalación limpia. No autoriza aplicar migraciones, modificar producción ni desplegar Edge Functions.

### D-013 — Aprobar bootstrap operativo local y policy admin JWT para `payment_events`

**Decisión:** aprobar para implementación local, **no producción**, un bootstrap operativo de `public.payment_events` (`supabase/bootstrap/20261125080000_payment_events_operational_bootstrap.sql`) y una policy admin JWT (`supabase/migrations/20261125090000_phase2f_payment_events_jwt_admin_policy.sql`). El bootstrap no reconstruye el DDL histórico: crea la tabla si falta, agrega solo columnas opcionales faltantes sin `DEFAULT`, valida tipos y constraints esenciales, y aborta ante incompatibilidad. No crea FK, índices secundarios, grants ni policies; la PK `id` genera su índice implícito. `appointment_id` queda nullable y sin FK. La autoridad admin es `public.security_platform_admin()` sobre el JWT firmado; se eliminan las policies legacy basadas en `profiles`. El hotfix exige una única policy SELECT permissive `TO authenticated` con expresión exacta `public.security_platform_admin()`.

**Razón:** `payment_events` no tiene DDL histórico recuperable y el hotfix no puede depender de `profiles.user_id`. Se necesita una recuperación operativa local, explícitamente no autoritativa, para poder probar la secuencia sin presentar el bootstrap como esquema histórico.

**Consecuencia:** el DDL histórico sigue **NOT RECOVERABLE** y la instalación limpia sigue **BLOCKED**. El bootstrap no se aplicó a producción. D-013 no autoriza aplicar migraciones, desplegar Edge Functions ni reactivar el cron.

**Estado:** aprobado por Founder para implementación local; no aplicado en producción.

### D-014 — Cerrar la reconciliación Phase 2F y no reaplicar migraciones ya registradas

**Decisión:** cerrar la reconciliación de Phase 2F-0/2F-1/2F-2a con el estado real de producción. `20261125100000` queda clasificada **APPLIED_WITH_STATEMENT_DRIFT**; `20261125120000` y `20261127120000` quedan **APPLIED**. No reaplicar ninguna. En la ventana autorizada del 10 dic 2026 se aplicaron además `20261113000000`, `20261125110000`, `20261210120000`, `20261128120000`, `20261204120000` y la serie `20261130120000`–`20261202120000`; `20261125090000` quedó **SUPERSEDED_BY_FORWARD**.

**Razón:** `supabase migration list` compara versión/fecha, no statements. La fila histórica de `20261125100000` se aplicó con policies legacy de `profiles`; el archivo local actual exige `security_platform_admin()`. Los privilegios efectivos sí reflejan el cierre de escritura cliente. Reaplicar cualquiera de las tres puede introducir drift adicional o romper el historial.

**Consecuencia:** la reconciliación Phase 2F queda cerrada y el ledger tiene **131** filas con Local=Remote. La producción **no** queda habilitada para payouts: `weekly-payouts` sigue suspendido, payouts deshabilitados, sin backfill y los cinco pagos intactos. La serie payout está instalada pero sin transferencias; `payout_claims`/`payout_claim_payments` vacías y `payout_logs=0`.

**Estado:** vigente. La ventana de aplicación ya se ejecutó; no autoriza habilitar payouts ni reactivar el cron.

### D-015 — Preparar localmente la forward de policy admin JWT para `payment_events`

**Decisión:** preparar y, en la ventana autorizada del 10 dic 2026, **aplicar** la migración `supabase/migrations/20261210120000_phase2f_forward_jwt_admin_policy.sql` como forward de la policy JWT. Depende de que `20261125100000` ya haya cerrado la ACL cliente. Retira **solo por nombre exacto** las 6 policies cliente legacy documentadas (`Admins can view all payment events`, `Authenticated users can insert payment events`, `Enable insert for admins`, `Enable insert for authenticated users`, `Enable select for admins v2`, `Users can view their own payment events`). No elimina policies desconocidas por coincidencia de expresiones; si una policy cliente inesperada permanece, el postcheck aborta y revierte. Preserva `Service role can manage payment events` y crea/valida `payment_events_admin_select` con `USING (public.security_platform_admin())`.

**Razón:** `20261125090000` no debe reproducirse out-of-order y no retira la auto-lectura ni las policies INSERT inertes. La forward parte del estado real post-hotfix, exige el ACL ya cerrado y falla seguro si el catálogo no coincide. Es la vía aprobada por D-014 para JWT.

**Preflight read-only (10 dic 2026):** lectura administrativa read-only (`current_user=postgres`, `transaction_read_only=on`), sin DDL/DML ni tokens impresos. `public.payment_events` contiene exactamente 7 policies permissive: las 6 legacy documentadas y `Service role can manage payment events`; no hay policies desconocidas. La expresión real de `Authenticated users can insert payment events` es `auth.role() = 'service_role' OR auth.uid() IS NOT NULL`, no `true`. `public.security_platform_admin()` es `STABLE`, no definer, `boolean`, `search_path=''`, evalúa `auth.jwt()->'app_metadata'->>'role'` y tiene `EXECUTE` para `anon`, `authenticated` y `service_role`; producción tiene 55 usuarios y 1 admin activo/confirmado con `raw_app_meta_data.role='admin'` (0 superadmin). ACL: `authenticated` solo `SELECT`; `anon`/`PUBLIC` sin privilegios; `service_role` con todos los privilegios. El ledger no contiene `20261210120000`. La auditoría funcional no halló dependencia legítima de la auto-lectura: los dashboards admin leen todo y dependen de la nueva policy JWT; los historiales de usuario usan `payments`/`pro_subscription_payments`; el servidor usa `service_role`; no hay RPC/vista/Edge de auto-lectura. Riesgo residual: clientes externos al repo y admins sin `app_metadata.role`.

**Límites:** no modificó grants, RLS, datos, funciones, triggers, `payments`, `payout_logs`, backfill, payouts, Edge, cron ni configuración de producción. No reemplaza `20261204120000` ni el enforcement `20261128120000`. Se aplicó con transacción y se registró con `migration repair`; no se usó `db push`. No se ejecutó PostgreSQL 17 real/staging ni se verificó un JWT admin en vivo; la lectura fue administrativa, no con el rol auditor dedicado.

**Validación:** `server/phase2fForwardJwtPolicy.test.mjs` (**11/11 PASS**, PGlite) cubre retiro de legacy, preservación de service_role, lectura admin JWT, bloqueo de no-admin/anon, idempotencia, grants intactos, policy desconocida `profiles` que permanece, policy de escritura desconocida y policy restrictiva inesperada, todas con aborto/rollback. Suite Phase 2F local: **38 passed / 11 skipped**; PostgreSQL 17/staging no se ejecutó porque Docker no está disponible en el host. SHA-256 de la migración: `383101d0285677bb4a8ff11859eb65509ec23ec4b9f7a058f863e00d60ae414f`; test: `cf52ed69e2458c73ba4ba4e14017c928455001c5f3207ae47da68d3c0666b827`.

**Rollback:** el archivo usa una transacción explícita; cualquier fallo revierte el retiro de policies. Tras un `COMMIT` autorizado, restaurar las definiciones capturadas en el preflight (`pg_get_expr`, roles, permissive/cmd) o aplicar una forward correctiva; no reaplicar versiones históricas ni editar el ledger. No hay grants que restaurar porque no se tocaron.

**Estado:** **APPLIED** (10 dic 2026), fila en ledger. Verificado: 2 policies finales, 6 legacy ausentes, `authenticated` sin JWT ve 0, `service_role` ve 103. No habilita payouts ni reactiva el cron.

---

## 5. Estado por fase

### 5.1 Fase 1 — Auditoría de seguridad

**Estado:** completada como auditoría; hallazgos abiertos; sin remediación aplicada.

Hallazgos críticos:

- **P0 — Creación arbitraria de pagos:** una RPC `SECURITY DEFINER` ejecutable por `anon` permitía insertar pagos con estado `succeeded`, moneda CLP, monto y beneficiario arbitrarios. El job de payout seleccionaba esos pagos y podía transferir dinero real.
- **P0 — Documentos públicos:** bucket `documents` público, con política `SELECT` pública; documentos profesionales, corporativos y legales accesibles por URL pública.
- **P0 — PII de perfiles:** políticas permisivas permitían a `anon` leer perfiles con emails, teléfonos, RUT y estados de verificación. Columnas de credenciales Mercado Pago existían; al momento de la auditoría no tenían valor.
- **P0 — Superficie `SECURITY DEFINER`:** 34 funciones ejecutables por `anon`; 32 de negocio sin verificación de `auth.uid()`. Permitían, entre otras, forjar verificación, cambiar RUT, otorgar Founder Pro, alterar gateway IDs y leer métricas.
- **Riesgos altos:** inserts autenticados en `payment_events`, `/create-payment` sin autenticación y webhook Edge sin firma.

**Decisión asociada:** D-001.

**Limitación:** no se probó explotación real; la clasificación es “exposición técnicamente posible” y “acceso indeterminable”.

### 5.2 Fase 2 — Contención financiera inicial

**Estado:** documentación y pruebas locales; **sin cambios en producción**.

- Se definió una secuencia de contención: preservar evidencia, suspender cron, revocar RPC, bloquear endpoints legacy, deshabilitar Edge, rotar secretos y reconciliar.
- Los tests locales de la fase quedaron **BLOQUEADOS** por ausencia de Docker; no se pudo ejecutar Supabase local ni RLS/triggers.
- Los SQL 01–06 son borradores históricos, no migraciones.
- La revisión histórica detectó que el SQL 02 no eliminaba un trigger y que el 06 tenía un bypass anónimo; las versiones actuales de esos borradores ya incluyen correcciones. No presentar esos hallazgos como estado actual sin verificar la versión.

**Decisión asociada:** D-008, D-009.

### 5.3 Fase 2B — Auditorías de creación de pagos, webhook y payout

**Estado:** auditorías completas; tests locales verdes en lo cubierto; **NO APTO global**.

- Creación de pagos: `/create-payment` legacy vivo, sin autenticación, con monto y beneficiario controlados por el cliente; Netlify legacy condicional; Edge de preferencias confía en ítems/precio/referencia del cliente.
- Webhook: el webhook del servidor es la única pieza madura (firma HMAC fail-closed, validación de monto/moneda, idempotencia). El webhook Edge de cotizaciones no verifica firma ni monto/moneda. `verify-payment` no exige autenticación y devuelve datos del pagador.
- Payout: el cron histórico estaba activo; el Edge desplegado no coincide con el código local endurecido.
- Tests financieros locales: **126 PASS, 0 FAIL**, pero no cubren el webhook Edge sin firma ni todos los endpoints legacy.

**Decisión asociada:** D-002, D-003, D-007.

### 5.4 Fase 2C — Inventario de endpoints y contención de emergencia

**Estado:** inventario completo; plan de emergencia **no ejecutado**; legacy sin cambios.

- Inventario de backend, Edge Functions, Netlify y llamadores.
- Hallazgo: Edge `create-payment` v84 activa, sin código fuente descargable; comportamiento desconocido y potencialmente crítico.
- Hallazgo: snapshot histórico con 0 pagos `succeeded` CLP, 4 `pending` CLP, 1 `succeeded` USD, `payout_logs=0`; las columnas de payout no existían.
- El plan de emergencia recomendaba suspender el cron, revocar RPC, bloquear `/create-payment`, retirar Netlify, deshabilitar Edge y rotar secretos. **No se ejecutó como parte de esa fase.**
- El cron se documentó históricamente activo; el estado actual confirmado es suspendido.

**Decisión asociada:** D-002, D-006, D-009.

### 5.5 Fase 2D — Matriz de dependencias y contención selectiva

**Estado:** análisis completo; pruebas locales verdes; **sin cambios en producción**.

- Matriz de dependencias para distinguir el flujo canónico de los flujos legacy.
- Conclusión: no bloquear Netlify hasta migrar `ContactModal`; no bloquear `/create-payment` hasta corregir el retry de `PaymentFailure`; no tocar el webhook firmado sin una prueba de defecto concreta.
- Reconciliación del pago real histórico: **no conciliado**. Moneda inconsistente, sin `booking_id`, sin `lawyer_amount`/`platform_fee`; transferencia manual sin respaldo en base de datos.
- `payout_logs=0` no prueba ausencia de pagos.
- Tests locales: **123 PASS**; no demuestran seguridad de producción.

**Decisión asociada:** D-005, D-007, D-009.

### 5.6 Fase 2E — Endurecimiento de privilegios RPC

**Estado:** migración **aplicada en producción**; SHA autorizado/aplicado `2f0418020ca44d59402f801d8e59a761a853f02937ee7e3d3aaf88b0b9923d2d`; versión remota `20261124183450`; reconciliada en Git mediante el commit `8f79b20`. Tests locales **130/130**. Legacy solo inventariado.

Migración: `supabase/migrations/20261124183450_phase2e_rpc_privilege_hardening.sql`

Efecto:

- revoca `PUBLIC`, `anon` y `authenticated` de cinco RPC financieras/de fundador;
- conserva `service_role` en esas cinco;
- para `get_company_metrics()` revoca `PUBLIC` y `anon`, conserva `authenticated` por el panel admin y `service_role` por el endpoint admin;
- no cambia datos ni definiciones de funciones.

Hallazgo principal: las seis funciones tenían EXECUTE implícito de `PUBLIC`; revocar solo `anon`/`authenticated` no habría eliminado el acceso.

Estado de producción: **aplicada**. No reaplicar. La verificación de solo lectura de los privilegios efectivos queda como requisito de cierre.

Riesgos residuales:

- `get_company_metrics` sigue disponible para cualquier usuario autenticado; moverlo a endpoint admin exclusivo queda como deuda.
- El endpoint admin de payout no envía `x-cron-secret`; debe fallar cerrado.
- Verificación de solo lectura de privilegios efectivos pendiente.
- Sin staging para pruebas adicionales.

**Decisión asociada:** D-004, D-006, D-007.

### 5.7 Fase 2F — Elegibilidad, integridad y aislamiento legacy

**Estado real (verificado 10 dic 2026):** Phase 2F y la ventana asociada quedaron **aplicadas y registradas**. `20261125100000` = **APPLIED_WITH_STATEMENT_DRIFT**; `20261125120000`, `20261127120000`, `20261125110000`, `20261128120000`, `20261204120000`, `20261113000000` y la serie payout `20261130120000`–`20261202120000` = **APPLIED**; `20261125090000` = **SUPERSEDED_BY_FORWARD**; `20261210120000` = **APPLIED**. Ledger: **131** filas; Local=Remote. `payment_events` tiene 2 policies (`service_role` ALL y `payment_events_admin_select`); `authenticated` sin JWT ve 0 y `service_role` ve 103. Enforcement instaló guard `NOT VALID`, inmutabilidad e índice webhook; ACL final `authenticated=SELECT`, `service_role=INSERT,SELECT`. B1.1 creó 10 tablas, policies, funciones y 2 buckets. **No reaplicar ninguna versión registrada.** El cron permanece suspendido, el Edge endurecido no se desplegó y los payouts siguen deshabilitados; `payout_claims`/`payout_claim_payments` vacías y `payout_logs=0`. `payment_events` histórico sigue **DDL NOT RECOVERABLE** (D-012); clean-install sigue **BLOCKED**. **No habilitada para payouts.**

Migraciones:

- `supabase/bootstrap/20261125080000_payment_events_operational_bootstrap.sql` — **nuevo bootstrap operativo local** (D-013), versionado en `b427b33`; SHA `3cfd569820783f70a221d81cc3f3c724ae09f45bb5c35d2c5aa34742fd64eb75`; no es DDL histórico.
- `supabase/migrations/20261125090000_phase2f_payment_events_jwt_admin_policy.sql` — **nueva policy admin JWT local** (D-013), versionada en `b427b33`; SHA `db56c1de35161953c5aa3d0b5c00b6dcd31f103d87834ac972558bdf2bfbceef`.
- `supabase/migrations/20261210120000_phase2f_forward_jwt_admin_policy.sql` — **APPLIED** (D-015), fila en ledger; SHA `383101d0285677bb4a8ff11859eb65509ec23ec4b9f7a058f863e00d60ae414f`; test `server/phase2fForwardJwtPolicy.test.mjs` 11/11 PASS. Retiró los 6 nombres legacy y creó la JWT admin; no tocó grants/datos/RLS.
- `supabase/migrations/20261125100000_phase2f_payment_events_privilege_hotfix.sql` — integrada localmente desde `8db8e89`; enmendada en esta tarea para JWT-only; versionada en `b427b33`; SHA `97f2b9b0b22b75372e84fe0c897cb77840d2ca2f276a57f1b78baba54a24fd11`.
- `supabase/migrations/20261125120000_phase2f_payout_eligibility.sql` — modificada localmente en esta tarea (btrim); versionada en `be977ee`; SHA actual `829fc1ad393428f6ba2b06d09fe90a1f5ac6d041a66ca6798ac43f1015ccbf81`; SHA histórico `36ad7eb1c50435e1186390734dee3639abf503ac6dbfcd2ef73f764a61038103`.
- `supabase/migrations/20261125110000_payments_payment_gateway_id.sql` — **nueva migración local**, versionada en `d1f27d5`; declara `payment_gateway_id text` si falta, sin backfill ni índice.
- `supabase/migrations/20261127120000_phase2f_integrity_compatibility.sql` — integrada localmente desde el commit local `8db8e89` (no ancestro de `HEAD`); publicada en `6590914`; modificada localmente en esta tarea (btrim); versionada en `be977ee`; SHA actual `c4359026d93e7fc6168ce093a3505a876167daa9bfc0fe408ad893eaa7b1a9d1`; SHA histórico `9c60b6bb13d11c0e48b2f9e92e4e92d1937136267ec1cdd169efeee2a9a39adc`.
- `supabase/migrations/20261128120000_phase2f_integrity_enforcement.sql` — integrada localmente desde el commit local `8db8e89` (no ancestro de `HEAD`); publicada en `6590914`; modificada localmente en esta tarea (btrim); versionada en `be977ee`; SHA actual `34d2c850c022204bb142979c79dbffc1196d59794fa6da7a3d9ea6f67c14240d`; SHA histórico `bf6bc7c36f2c7fb2982a1916b8f88a917aad306c21c193cdf0590284915a2f30`.
- El archivo monolítico `20261127120000_phase2f_integrity_hardening.sql` fue reemplazado por el split; no aplicar.

`payment_events` no tiene `CREATE TABLE` en la cadena versionada; las migraciones de RLS/traceability asumen que existe. Está clasificado como **DDL NOT RECOVERABLE** (D-012). La hipótesis de aprovisionamiento fuera de la cadena versionada no está confirmada. No hay fuente fiable para reconstruir el DDL histórico. D-013 aprueba un **bootstrap operativo local** que no reconstruye ese DDL, no crea FK/índices secundarios/grants/policies (la PK `id` conserva su índice implícito) y no desbloquea clean-install; no se aplicó en producción.

Preflight productivo (solo lectura):

- PostgreSQL 17.4.1; Phase 2E aplicada (`20261124183450`); Phase 2F, enforcement, ACL, B1.1 y serie payout aplicadas; ledger 131.
- 102 `payment_events`: 5 `success` (4 webhook, 1 migration); 5 `payments` (4 `pending/CLP`, 1 `succeeded/USD`); 0 `succeeded/CLP`; 0 `processing/completed`; 0 elegibles; todos `payment_gateway_id` nulos; eventos `success` huérfanos; sin backfill.
- Índice `payment_events_success_payment_once` válido y coincidente; sin duplicados ni `success` con `payment_id` nulo/vacío.
- `authenticated` conserva solo `SELECT` en `payment_events`; `anon`/`PUBLIC` no tienen privilegios; `payments` no tiene `TRUNCATE` cliente. El hotfix está aplicado.
- `service_role` conserva `INSERT,SELECT` en `payment_events`; `UPDATE`/`DELETE`/`TRUNCATE` fueron revocados por `20261204120000`.
- Los dashboards admin leen `payment_events` como `authenticated`: `FunnelDashboard.tsx:155`, `analytics.tsx:208`. Producción tiene **2 policies** (`Service role can manage payment events` y `payment_events_admin_select`); las 3 SELECT legacy y 3 INSERT inertes fueron retiradas por la forward `20261210120000`, aplicada el 10 dic 2026.

**Estados de preflight:** la verificación read-only del 9 dic 2026 revalidó ledger, ACL/RLS, columnas, constraints, funciones/triggers e índice. Confirmó los estados de §5.7 y el drift de statements del hotfix. La ventana autorizada del 10 dic 2026 aplicó y verificó enforcement/ACL; la aceptación con JWT admin real sigue pendiente.

Efecto del hotfix:

- `payment_events`: revoca ALL a `PUBLIC`, `anon` y `authenticated`; re-otorga SELECT a `authenticated` solo si RLS está habilitada y existe una única policy SELECT permissive `TO authenticated` cuya expresión normalizada sea exactamente `public.security_platform_admin()`, con `polwithcheck IS NULL`. Si no puede probarlo, la migración aborta.
- `payment_events`: rechaza policies SELECT/ALL restantes que dependan de `profiles` y otras policies que usen `security_platform_admin()`. La autoridad admin es JWT-only; no depende de `profiles.user_id`.
- `payments`: revoca `TRUNCATE` a `PUBLIC`, `anon` y `authenticated`; no cambia otros grants ni RLS.
- `service_role` conserva las escrituras requeridas por el webhook legacy hasta `2F-2b`.
- No crea policies (la policy la crea `20261125090000`), no modifica datos y no aplica enforcement.

Efecto de elegibilidad:

- agrega `confirmed_at`, `confirmation_source` y `payout_eligible` (default `false`, `NOT NULL`);
- no hace backfill: todo histórico queda no elegible;
- agrega un CHECK `NOT VALID` que exige, para `payout_eligible=true`: `status='succeeded'`, `confirmed_at`, `confirmation_source='mercadopago_webhook'`, `payment_gateway_id` no vacío, `currency='CLP'`, `lawyer_id`, `lawyer_amount>0` y `amount>0`;
- agrega triggers para forzar pagos de clientes a `pending`, proteger campos financieros, canonicalizar el gateway desde metadata y reconciliar confirmaciones desde `payment_events.success` canónico;
- bloquea `pending -> processing` si el pago no es elegible;
- crea índice de cola de payouts elegibles.

Efecto de integridad (split):

- `2F-2a` crea el RPC canónico, los helpers, `FOR UPDATE` en reconciliación y el índice único de idempotencia. No bloquea inserciones directas de `success`; es compatible con el webhook legacy.
- `2F-2b` agrega el guard de `success`, la inmutabilidad, la evidencia canónica en `payments` y las revocaciones definitivas. Requiere que el backend ya use `record_webhook_payment_event(...)`.
- `2F-2b` preserva SELECT para `authenticated`; sin ese grant se rompen los dashboards admin.
- `record_webhook_payment_event(...)` es `SECURITY DEFINER`, con EXECUTE solo para `service_role`; inserta el evento canónico o promueve un evento legacy no canónico.
- el RPC es idempotente por `payment_id`, devuelve el mismo evento y no reescribe evidencia canónica;
- al recibir un duplicado canónico reconcilia pagos pendientes sin reescribir el evento;
- `zz_protect_canonical_payment_events` bloquea UPDATE/DELETE de eventos `success`; solo permite la promoción interna del RPC;
- el handler del webhook trata `23505` como benigno únicamente si ya existe un evento `success/completed` con `metadata.source='webhook'`; en caso contrario falla cerrado con 500 y no crea appointments ni envía emails;
- no modifica Edge Functions, cron ni datos históricos. El cambio de `server.mjs` fue integrado localmente desde `8db8e89`, **versionado en `be977ee`**.

**Modelo A aprobado (D-011):** `service_role` está dentro de la frontera de confianza. Puede invocar el RPC y fabricar evidencia canónica; eso es un riesgo residual aceptado, no una garantía de origen Mercado Pago. La autenticidad del webhook se verifica en el backend mediante HMAC `x-signature` fail-closed y consulta/validación con Mercado Pago.

**Estado de bloqueantes:**

- **Hotfix:** **APPLIED_WITH_STATEMENT_DRIFT**. El ledger tiene `20261125100000`; los privilegios efectivos están aplicados (cliente solo SELECT; anon/PUBLIC sin acceso; sin TRUNCATE cliente en `payments`). La fila histórica se aplicó con policies legacy de `profiles`; el archivo local actual es JWT-only. **No reaplicar**; la forward `20261210120000` se aplicó el 10 dic 2026.
- **Gateway:** `20261125110000` **APPLIED** (no-op idempotente). La columna `payments.payment_gateway_id` es `text` y quedó comentada; v4 agregó el índice único btrim. **No reaplicar.**
- **2F-2a (compatibilidad):** **APPLIED**. `20261127120000` está en ledger; RPC, reconciliador `FOR UPDATE`, guards e índice presentes. Producción usa `trim`, local `btrim`; equivalente. **No reaplicar.**
- **2F-2b (enforcement):** **APPLIED** el 10 dic 2026. Guard `NOT VALID`, inmutabilidad, índice webhook y trigger canónico presentes; `20261204120000` redujo `service_role` a `INSERT,SELECT`. La fabricación vía RPC como `service_role` sigue aceptada por Modelo A (R-15). No reaplicar.
- **`payment_events`:** **DDL histórico NOT RECOVERABLE** (D-012). La hipótesis de aprovisionamiento fuera de la cadena versionada no está confirmada. D-013 crea un bootstrap operativo local sin reconstruir el DDL histórico; la reproducibilidad completa y la instalación limpia siguen bloqueadas. El bootstrap no se aplicó en producción. `appointments` y `profiles.user_id` tampoco tienen DDL versionado; el hotfix ya no depende de `profiles.user_id`.

**No habilita payouts.** La ventana aplicó forward JWT, gateway, enforcement, ACL, B1.1 y serie payout con backup previo. Pendientes operativos: aceptación con JWT admin real, despliegue/verificación Netlify-Render, prueba de flujos B1.1 y hardening de grants históricos de `payout_logs`. Sin staging no se probó contra una copia real de producción.

Riesgos residuales adicionales:

- `service_role` comprometido puede invocar el RPC y fabricar evidencia canónica; aceptado fuera del modelo de amenaza de Phase 2F;
- admin o propietario de la BD comprometidos quedan fuera de alcance;
- Phase 2F no demuestra criptográficamente el origen Mercado Pago; depende de la verificación HMAC/API del backend;
- sin staging: la migración y los triggers no se probaron contra una copia real de producción;
- índice único: el estado válido y sin duplicados fue revalidado en producción el 9 dic 2026; `CREATE UNIQUE INDEX IF NOT EXISTS` no reemplaza un índice homónimo con otra definición y requiere preflight/reconciliación;
- `payment_events` histórico es **DDL NOT RECOVERABLE** (D-012); la hipótesis de aprovisionamiento fuera de Git no está confirmada; la reproducibilidad completa está bloqueada. D-013 crea un bootstrap operativo local explícitamente no histórico, no aplicado en producción, que no desbloquea clean-install;
- `appointments` y `profiles.user_id` tampoco tienen DDL versionado; `appointments` sigue bloqueando la instalación limpia, mientras que el hotfix y la policy admin ya no dependen de `profiles.user_id`;
- RLS de `payment_events` conserva SELECT para `authenticated`; el hotfix cerró escrituras cliente y enforcement mantiene SELECT para dashboards admin. Producción tiene 2 policies (`service_role` ALL y `payment_events_admin_select`); las 6 legacy fueron retiradas por la forward `20261210120000`, aplicada el 10 dic 2026;
- los dashboards admin (`FunnelDashboard.tsx:155`, `analytics.tsx:208`) dependen de SELECT `authenticated`; cualquier revocación total de SELECT es una regresión;
- `payments` conserva grants amplios de INSERT/UPDATE/DELETE para clientes además de RLS; el hotfix solo retira `TRUNCATE`. Endurecer el resto es deuda separada;
- PostgreSQL 17 local validado con Docker; sigue sin staging ni copia real de producción;
- si cambia `metadata.provider_payment_id` o `metadata.source`, la reconciliación deja de funcionar;
- pago preexistente por booking: el webhook no convierte a `succeeded` un pago ya existente para el mismo booking; el flujo canónico actual no crea el pago antes del webhook, pero es deuda a vigilar;
- sin backfill: los históricos permanecen no elegibles; cualquier backfill requiere evidencia de Mercado Pago y aprobación separada;
- cron inactivo: el sistema no paga automáticamente mientras no se autorice.

**Decisión asociada:** D-002, D-003, D-004, D-005, D-011, D-012, D-013, D-014.

---

## 6. Matriz de migraciones y SQL

**Fase 2E:** aplicada en producción. SHA autorizado/aplicado `2f0418020ca44d59402f801d8e59a761a853f02937ee7e3d3aaf88b0b9923d2d`; versión remota `20261124183450`; reconciliada en Git mediante `8f79b20`.  
**Fase 2F:** reconciliación y aplicación cerradas el 10 dic 2026. `20261125100000` **APPLIED_WITH_STATEMENT_DRIFT**; `20261125120000`, `20261127120000`, `20261125110000`, `20261128120000`, `20261204120000`, `20261113000000` y la serie payout **APPLIED**; `20261125090000` **SUPERSEDED_BY_FORWARD**; `20261210120000` **APPLIED**. Ledger 131. No reaplicar; ver D-014, D-015 y §5.7.

| Elemento | Commit | SHA/registro remoto | Estado Git | Estado producción | Efecto | Decisión |
|---|---|---|---|---|---|---|
| `20261124183450_phase2e_rpc_privilege_hardening.sql` | `8f79b20` | `2f0418020ca44d59402f801d8e59a761a853f02937ee7e3d3aaf88b0b9923d2d` / `20261124183450` | Versionada y reconciliada | **Aplicada** | Revoca EXECUTE de RPC financieras; conserva `service_role` | D-004 |
| `supabase/bootstrap/20261125080000_payment_events_operational_bootstrap.sql` | — | `3cfd569820783f70a221d81cc3f3c724ae09f45bb5c35d2c5aa34742fd64eb75` | Bootstrap operativo local; `b427b33` | **No aplicado** | Crea/valida `payment_events` operativa si falta; sin FK, índices secundarios, grants ni policies (PK `id` con índice implícito) | D-013 |
| `20261125090000_phase2f_payment_events_jwt_admin_policy.sql` | — | `db56c1de35161953c5aa3d0b5c00b6dcd31f103d87834ac972558bdf2bfbceef` | Nueva policy local; `b427b33` | **SUPERSEDED_BY_FORWARD** (fila reparada; no aplicada) | Sus efectos quedaron cubiertos por `20261210120000`: 2 policies finales y 6 legacy ausentes; no reaplicar out-of-order | D-013, D-014, D-015 |
| `20261125100000_phase2f_payment_events_privilege_hotfix.sql` | — | `97f2b9b0b22b75372e84fe0c897cb77840d2ca2f276a57f1b78baba54a24fd11` | Enmendada localmente; `b427b33` | **Aplicada con drift de statements** | Cierra escrituras cliente y TRUNCATE; la fila histórica usó policies `profiles`, no la JWT del archivo | D-004, D-011, D-013, D-014 |
| `20261125120000_phase2f_payout_eligibility.sql` | `91926b5` (rama fuente) | `829fc1ad393428f6ba2b06d09fe90a1f5ac6d041a66ca6798ac43f1015ccbf81` (actual); histórico `36ad7eb1c50435e1186390734dee3639abf503ac6dbfcd2ef73f764a61038103` | Modificada localmente (btrim); `be977ee` | **Aplicada** | Elegibilidad, guard `NOT VALID`, functions/triggers e índice de cola; sin backfill | D-003, D-004, D-005, D-014 |
| `20261125110000_payments_payment_gateway_id.sql` | — | — | Nueva migración local; `d1f27d5` | **APPLIED** (10 dic 2026) | Declara `payment_gateway_id text` si falta; sin backfill; v4 agregó el índice único btrim | D-004, D-014 |
| `20261127120000_phase2f_integrity_compatibility.sql` | — | `c4359026d93e7fc6168ce093a3505a876167daa9bfc0fe408ad893eaa7b1a9d1` (actual); histórico `9c60b6bb13d11c0e48b2f9e92e4e92d1937136267ec1cdd169efeee2a9a39adc` | Publicada en `6590914`; modificada localmente (btrim); `be977ee` | **Aplicada** | RPC, helpers, FOR UPDATE, guards e índice; `trim` vs `btrim` equivalente | D-004, D-011, D-014 |
| `20261128120000_phase2f_integrity_enforcement.sql` | `20261128120000` | `34d2c850c022204bb142979c79dbffc1196d59794fa6da7a3d9ea6f67c14240d` (actual); histórico `bf6bc7c36f2c7fb2982a1916b8f88a917aad306c21c193cdf0590284915a2f30` | Publicada en `6590914`; modificada localmente (btrim); `be977ee` | **APPLIED** | Guard `NOT VALID`, inmutabilidad, evidencia canónica e índice webhook; ACL reducida por `20261204120000` | D-004, D-011, D-014 |
| `20261210120000_phase2f_forward_jwt_admin_policy.sql` | `20261210120000` | `383101d0285677bb4a8ff11859eb65509ec23ec4b9f7a058f863e00d60ae414f` | Forward aplicada el 10 dic 2026 | **APPLIED** | 2 policies finales, 6 legacy ausentes; `authenticated` sin JWT ve 0; `service_role` ve 103 | D-014, D-015 |
| `docs/security/sql/01`–`06` | — | — | Referencia histórica; no presente en el árbol actual | No aplicados | Contención histórica | D-008 |

**Regla operativa:** Fase 2E no se reaplica. Fase 2F ya está aplicada y no se reaplica; cualquier cambio debe ir en una migración forward con respaldo, ventana, revalidación de índice/datos/RLS, verificación posterior y autorización registrada. El orden histórico local quedó documentado: preflight → bootstrap D-013 → policy JWT → hotfix → forward `20261210120000` → gateway → elegibilidad → `2F-2a` → backend con RPC → `2F-2b`; **no repetirlo**. La forward JWT no sustituye `20261204120000` ni enforcement. El bootstrap D-013 no es DDL histórico y no se aplica en producción sin autorización específica.

---

## 7. RPC financieras y privilegios

| RPC | Riesgo histórico | Estado deseado | Estado actual documentado |
|---|---|---|---|
| `create_payment_secure(...)` | Inserta pagos arbitrarios, incluso `succeeded` CLP | Solo `service_role` | Fase 2E aplicada; verificación de privilegios efectivos pendiente |
| `update_payment_gateway_id(uuid,text)` | Altera cualquier pago | Solo `service_role` | Fase 2E aplicada; verificación de privilegios efectivos pendiente |
| `claim_pro_founder_slot(uuid)` | Otorga entitlement Founder | Solo `service_role` | Fase 2E aplicada; verificación de privilegios efectivos pendiente |
| `reserve_pro_founder_slot(uuid,integer)` | Reserva cupos arbitrariamente | Solo `service_role` | Fase 2E aplicada; verificación de privilegios efectivos pendiente |
| `reconcile_pro_founders()` | Recalcula Founders sin autorización | Solo `service_role` | Fase 2E aplicada; verificación de privilegios efectivos pendiente |
| `get_company_metrics()` | Métricas comerciales | `authenticated` + `service_role`; deuda mover a admin-only | Fase 2E aplicada; `authenticated` conservado; verificación pendiente |
| `zz_reconcile_payment_confirmation(uuid)` | Confirmación de pago | Solo `service_role` | **Aplicada** (2F-2a); `SECURITY DEFINER`, `FOR UPDATE` |
| `record_webhook_payment_event(text,numeric,uuid,uuid,jsonb)` | Inserta/promueve evidencia canónica; `service_role` puede fabricarla | Solo `service_role`; operación privilegiada | **Aplicada** (2F-2a); `SECURITY DEFINER`, EXECUTE solo `service_role`; riesgo residual R-15 aceptado por D-011 |

**Nota:** el servidor usa `service_role` para el flujo canónico. Fase 2E ya está aplicada; la verificación de solo lectura debe confirmar que el servidor conserva `service_role` y que los clientes no tienen EXECUTE. Bajo Modelo A, `record_webhook_payment_event()` no pretende probar criptográficamente el origen Mercado Pago; la autenticidad se verifica antes en el backend.

---

## 8. Estado del cron y del payout

| Elemento | Estado actual | Evidencia | Decisión |
|---|---|---|---|
| Cron `weekly-payouts` | **Suspendido** | Consulta read-only `cron.job`: job de payouts `active=false`; 0 jobs activos que invoquen `process-weekly-payouts` (11 dic 2026) | No reactivar sin D-002/D-004 |
| Edge `process-weekly-payouts` | v28 **ACTIVE**, no endurecida | `supabase functions list` (11 dic 2026) | No desplegar el endurecido sin autorización |
| Trigger manual `/api/admin/trigger-payout` | Roto (401) | Fase 2E | No usar |
| `payout_logs` | **0 verificado** (11 dic 2026) | Consulta read-only | No usar como prueba de ausencia histórica |
| Pago real histórico | No conciliado | Fase 2D | Escalar; no crear `succeeded` manualmente |

**Advertencia:** `cron.job_run_details` puede mostrar ejecuciones “succeeded” solo porque el `net.http_post` fue encolado; no confirma que la Edge Function haya pagado.

---

## 9. Riesgos abiertos

| ID | Riesgo | Severidad | Estado | Mitigación requerida |
|---|---|---|---|---|
| R-01 | Privilegios efectivos de RPC no verificados tras Fase 2E | P1/P0 hasta verificar | Abierto | Verificación de solo lectura |
| R-02 | Documentos en bucket público | P0 | Abierto | Hacer privado, signed URLs, evaluar exposición |
| R-03 | PII de perfiles legible por `anon` | P0 | Abierto | RLS restrictiva y verificación |
| R-04 | Webhook Edge sin firma ni validación de monto | P0 | Abierto | Firmar o retirar; usar webhook canónico |
| R-05 | `/create-payment` legacy sin auth y precio cliente | P0 | Abierto | Migrar llamadores y bloquear |
| R-06 | Edge `create-payment` v84 sin fuente revisada | P1/P0 desconocido | No verificado | Obtener fuente, inventariar y retirar |
| R-07 | `verify-payment` sin auth y con PII | P1 | Abierto | Exigir JWT/ownership y minimizar respuesta |
| R-08 | OAuth con token en query string | P1 | Abierto | Entregar token por canal seguro |
| R-09 | Edge de payout incompatible con esquema | P1 | Abierto | Migración Fase 2F, despliegue y verificación |
| R-10 | Fase 2F aplicada; payouts aún no habilitados | P1 | **Mitigado en migraciones** | Ledger 131; enforcement/ACL/forward/serie payout aplicados; no reaplicar; falta aceptación funcional y despliegue |
| R-11 | Secreto embebido en comando de cron | P1 | Abierto | Rotar y recrear sin secreto en texto plano |
| R-12 | Pago real histórico no conciliado | P1 | Abierto | Reconciliación Mercado Pago |
| R-13 | Legacy sin aislamiento completo | P1 | Abierto | Ejecutar plan de aislamiento |
| R-14 | **2F-2a:** evento `success` de cliente puede ocupar el índice único antes del webhook; `23505` tratado como duplicado benigno sin canonicalizar ni completar elegibilidad | P0 | **Mitigado en producción (hotfix + 2F-2a aplicados)** | Escrituras cliente cerradas; RPC promueve legacy y handler falla cerrado; monitorear evento no canónico histórico |
| R-15 | **2F-2b / Modelo A:** `service_role` puede invocar el RPC privilegiado y fabricar evidencia canónica; el bypass directo de `payout_eligible` sin evidencia queda bloqueado | P1 | **Aceptado — fuera de alcance** | D-011: `service_role` es frontera de confianza; documentar y monitorear; SELECT admin conservado |
| R-16 | **`payment_events` DDL histórico NOT RECOVERABLE:** no existe DDL histórico versionado; baseline histórico no aprobado; `appointments` no versionado | P0 | Abierto; bootstrap operativo local D-013 aprobado para pruebas | D-012/D-013; el bootstrap no es histórico ni se aplicó en producción; clean-install sigue bloqueado; autoridad admin JWT aplicada; Phase 2F/ACL verificadas |

---

## 10. Aprobaciones requeridas

| Acción | Autorizador | Estado |
|---|---|---|
| Verificar privilegios efectivos de Fase 2E (solo lectura) | Founder + ops | Pendiente |
| Aprobar Modelo A y cerrar hotfix + 2F-2a/2F-2b en pruebas locales | Founder | **Aprobado** (D-011); 2F-0/1/2a/2b aplicadas y registradas |
| Aprobar bootstrap operativo local de `payment_events` y su posición antes del hotfix | Founder + DB | **Aprobado para pruebas locales** (D-013); no aplicado en producción |
| Aprobar autoridad admin JWT de `payment_events` y eliminación de policies legacy con `profiles` | Founder | **Aprobado y aplicado** (10 dic 2026); 2 policies finales |
| Aprobar tratamiento de `appointments` como dependencia no versionada | Founder + DB | Pendiente; `profiles.user_id` ya no es dependencia del hotfix |
| Commit/push de la migración de integridad y cambios de webhook | Founder + ops | **Hecho**: `main` `f0f48dd` desplegado (Netlify/Render) |
| Revalidación pre-aplicación de índice/datos legacy | Founder + DB | **Hecha** (9 dic 2026); enforcement/ACL aplicados el 10 dic 2026 |
| Aplicar migraciones Fase 2F | Founder + ops | **Completado** (10 dic 2026): 2F, B1.1, enforcement, ACL y payout v2/v3/v4 aplicadas; ledger 131 |
| Desplegar Edge de payouts endurecido | Founder + ops | Pendiente |
| Reactivar cron de payouts | Founder | Pendiente |
| Bloquear endpoints legacy | Founder + ops | Pendiente |
| Rotar secretos | Founder + ops | Pendiente |
| Comunicación externa o legal | Founder + legal | Pendiente |

---

## 11. Criterios de salida

Para pasar de “NO APTO” a un estado operativo controlado:

1. Fase 2E aplicada; verificación de solo lectura de privilegios efectivos completada: clientes sin EXECUTE en RPC financieras.
2. Modelo A aprobado; recuperación operativa local D-013 aprobada para pruebas, sin presentarla como DDL histórico; `appointments` resuelto o aceptado explícitamente; `profiles.user_id` ya no es dependencia del hotfix; hotfix, gateway y 2F-2a/2F-2b integrados y probados localmente; Fase 2F aplicada y verificada en el orden preflight → bootstrap D-013 (solo prueba local) → policy JWT → hotfix → gateway → elegibilidad → 2F-2a → backend → verificación del backend → 2F-2b: columnas, constraints, triggers, índice y ACL presentes; SELECT admin conservado; cola elegible en 0; históricos no elegibles; revalidación pre-aplicación de índice/datos/RLS completada. Si falta el DDL base de `payment_events`, el bootstrap no está autorizado para el entorno o el índice difiere, no continuar. La instalación limpia sigue bloqueada por D-012.
3. Edge de payouts desplegado solo después de la migración y con prueba controlada.
4. Cron reactivado solo con aprobación explícita y monitoreo.
5. Legacy inventariado, migrado y bloqueado sin romper el flujo canónico.
6. Webhook Edge firmado o retirado.
7. PII de `verify-payment`, pagos y documentos autenticada y minimizada.
8. Pago real histórico reconciliado con Mercado Pago.
9. Evidencia preservada y decisión de notificación documentada con legal.
10. Ningún secreto en documentos, logs, comandos o repositorio.

---

## 12. Limitaciones de este registro

- La auditoría original no tuvo acceso de escritura a producción. La ventana autorizada del 10 dic 2026 sí ejecutó SQL de producción (migraciones y `migration repair`), con backup lógico previo, transacciones explícitas y verificación por catálogo; no hubo staging.
- La suite histórica reportada en `8db8e89` se ejecutó con PGlite y PostgreSQL 17 local (`postgres:17-alpine`); no sustituye producción. En esta revisión se ejecutó la suite local posterior: **149 PASS** (59 + 90), incluido PostgreSQL 17, más **11/11 PASS** de `phase2fForwardJwtPolicy.test.mjs` en PGlite. La ventana de migraciones ejecutó además 8 archivos de test de B1.1/gateway/payout/integridad/Phase 2F: **165 PASS**. La forward no se validó en PostgreSQL 17 porque Docker no está disponible en el host.
- Se verificaron el ledger remoto (131, Local=Remote), el catálogo de las migraciones aplicadas y las policies/ACL; el cron de payouts se verificó inactivo y 0 jobs activos invocan `process-weekly-payouts`. No se verificaron secretos ni una transferencia real. Edge Functions se inventarió: `process-weekly-payouts` sigue ACTIVE v28 y no se desplegó. La consulta de `cron.job` expuso credenciales en la sesión del 11 dic 2026 (sin incluirlas aquí); la rotación queda pendiente y requiere autorización.
- Las migraciones de integridad `2F-2a`/`2F-2b` fueron publicadas en `6590914` y modificadas localmente (btrim) en commits locales de este paquete; el hotfix, el gateway y los cambios de webhook fueron integrados localmente desde el commit local `8db8e89` (no ancestro de `HEAD`) y están versionados en este paquete; la migración de elegibilidad también fue modificada localmente (btrim) en commits locales de este paquete. En esta tarea se agregó localmente el bootstrap operativo D-013, se aplicó la policy JWT en producción y se enmendó el hotfix local. `payment_events` histórico es **DDL NOT RECOVERABLE** (D-012); la hipótesis de aprovisionamiento fuera de Git no está confirmada; el bootstrap D-013 no es DDL histórico, no se aplicó en producción y no desbloquea clean-install; Phase 2F, enforcement, ACL y B1.1 fueron aplicadas y verificadas en producción el 10 dic 2026 (D-014/D-015).
- Los documentos fuente son históricos y pueden contener afirmaciones superadas.
- No se incluyó evidencia cruda, PII, secretos ni identificadores financieros.

---

## 13. Referencias

- `docs/security/PHASE_1_SECURITY_AUDIT.md`
- `docs/security/INCIDENT_ASSESSMENT.md`
- `docs/security/PHASE_1_REMEDIATION_PLAN.md`
- `docs/security/PHASE_2_FINANCIAL_CONTAINMENT.md`
- `docs/security/PHASE_2_REVIEW.md`
- `docs/security/PHASE_2_MIGRATION_REVIEW.md`
- `docs/security/PHASE_2_LOCAL_TEST_RESULTS.md`
- `docs/security/PHASE_2B_PAYMENT_CREATION_AUDIT.md`
- `docs/security/PHASE_2B_WEBHOOK_AUDIT.md`
- `docs/security/PHASE_2B_PAYOUT_CRON_ASSESSMENT.md`
- `docs/security/PHASE_2B_FINANCIAL_TEST_RESULTS.md`
- `docs/security/PHASE_2C_ENDPOINT_INVENTORY.md`
- `docs/security/PHASE_2C_PAYMENT_ENDPOINT_AUDIT.md`
- `docs/security/PHASE_2C_WEBHOOK_REVIEW.md`
- `docs/security/PHASE_2C_EMERGENCY_CONTAINMENT.md`
- `docs/security/PHASE_2D_DEPENDENCY_RISK_MATRIX.md`
- `docs/security/PHASE_2D_REAL_PAYMENT_RECONCILIATION.md`
- `docs/security/PHASE_2D_SELECTIVE_CONTAINMENT_PLAN.md`
- `docs/security/PHASE_2E_IMPLEMENTATION_REPORT.md`
- `docs/security/PHASE_2E_PRECHECK.md`
- `docs/security/PHASE_2E_PAYOUT_CONTAINMENT.md`
- `docs/security/PHASE_2E_LEGACY_ISOLATION.md`
- `docs/security/PHASE_2F_PAYOUT_ELIGIBILITY.md`
- `supabase/migrations/20261124183450_phase2e_rpc_privilege_hardening.sql`
- `supabase/bootstrap/20261125080000_payment_events_operational_bootstrap.sql`
- `supabase/migrations/20261125090000_phase2f_payment_events_jwt_admin_policy.sql`
- `supabase/migrations/20261125100000_phase2f_payment_events_privilege_hotfix.sql`
- `supabase/migrations/20261125120000_phase2f_payout_eligibility.sql`
- `supabase/migrations/20261127120000_phase2f_integrity_compatibility.sql`
- `supabase/migrations/20261128120000_phase2f_integrity_enforcement.sql`

---

**Fin del registro.** Cualquier cambio de estado debe reflejarse aquí con fecha, autorización y evidencia verificable.
