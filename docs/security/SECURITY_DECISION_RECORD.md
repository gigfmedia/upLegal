# Security Decision Record — LegalUp

**Clasificación:** interno y confidencial  
**Fecha:** 3 de diciembre de 2026<br>
**Versión:** 1.3 — recuperación operativa local<br>
**Alcance:** decisiones de seguridad y estado de contención financiera desde Fase 1 hasta Fase 2F  
**Naturaleza:** documento de decisión. No ejecuta cambios, no aplica migraciones y no reemplaza un runbook operativo.

> **Actualización de estado:** `8db8e89` es un commit local de otra rama y **no es ancestro de `HEAD`**. `2F-2a`/`2F-2b` fueron publicadas en `6590914` y modificadas localmente (btrim) en `be977ee`; el handler está en `be977ee`, el gateway y v2/v3 en `d1f27d5`, y v4 en `1e75f79`. Resultados locales posteriores: **149 PASS** (59 en 6 archivos Phase 2F/webhook/gateway/elegibilidad + 90 en payouts/integridad/concurrencia), incluido PostgreSQL 17. Las cifras históricas 70/70 y 32/32 quedan superadas.
>
> **Publicación local:** commits `d1f27d5` (Edge v3, v2/v3 y gateway), `1e75f79` (v4), `be977ee` (btrim) y el commit documental de este paquete. Ninguno se aplicó en producción.

---

## 1. Propósito

Consolidar en un solo registro:

- los hallazgos que motivaron la contención;
- qué se decidió en cada fase;
- qué está versionado en Git y qué está aplicado en producción;
- qué sigue bloqueado;
- qué autorizaciones faltan antes de habilitar pagos o payouts;
- qué afirmaciones son históricas y ya no deben presentarse como estado actual.

Este documento se basa en evidencia documental y en el estado del repositorio. **No se verificó producción en vivo más allá del preflight de solo lectura documentado en §5.7.** Por lo tanto, toda afirmación sobre producción se limita a lo que los documentos de fase registran y debe confirmarse antes de operar.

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

### D-004 — Fase 2E aplicada; Fase 2F no aplicar sin respaldo, revalidación pre-aplicación y autorización

**Decisión:** Fase 2E está aplicada en producción; no reaplicarla. Mantener como requisito una verificación de solo lectura de los privilegios efectivos. Fase 2F fue integrada localmente desde el commit local `8db8e89` (no ancestro de `HEAD`): elegibilidad existente, más hotfix, gateway `20261125110000` y split de integridad `2F-2a`/`2F-2b`. `2F-2a`/`2F-2b` fueron publicadas en `6590914` y modificadas localmente (btrim) en commits locales de este paquete; el handler y el gateway están versionados en commits locales de este paquete. Ninguna aplicación nueva está en producción. No aplicar Fase 2F sin respaldo, ventana, revalidación pre-aplicación de índice/datos/RLS y autorización registrada.

**Razón:** Fase 2E fue aplicada con SHA autorizado/aplicado `2f0418020ca44d59402f801d8e59a761a853f02937ee7e3d3aaf88b0b9923d2d`, versión remota `20261124183450` y reconciliación en Git mediante el commit `8f79b20`. Fase 2F no se probó contra una copia real de producción. El hotfix y el split 2F-2a/2F-2b quedaron cerrados en pruebas locales; el Modelo A fue aprobado en D-011.

**Estado:** Fase 2E aplicada; verificación de privilegios efectivos pendiente. Fase 2F no aplicada; hotfix, gateway y 2F-2a/2F-2b integrados localmente desde el commit local `8db8e89` (no ancestro de `HEAD`); `2F-2a`/`2F-2b` publicadas en `6590914` y modificadas localmente (btrim) en commits locales de este paquete; handler y gateway versionados en commits locales de este paquete. En esta tarea se agregaron localmente el bootstrap operativo de `payment_events`, la policy admin JWT y la validación exacta del hotfix (D-013); no se aplicó nada en producción. El preflight de solo lectura está **registrado en `8db8e89`**, no reejecutado en esta tarea; revalidación pre-aplicación de índice y datos legacy y aplicación siguen pendientes. `payment_events` histórico sigue clasificado como **DDL NOT RECOVERABLE** (D-012); la reproducibilidad completa y la instalación limpia están bloqueadas.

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

**Estado:** integración local desde el commit local `8db8e89` (no ancestro de `HEAD`); incluye elegibilidad existente, hotfix de privilegios, gateway `20261125110000` y split `2F-2a`/`2F-2b`. `2F-2a`/`2F-2b` fueron publicadas en `6590914` y modificadas localmente (btrim) en commits locales de este paquete; handler y gateway están versionados en commits locales de este paquete. En esta tarea se agregaron localmente el bootstrap operativo de `payment_events` (D-013), la policy admin JWT y la validación exacta del hotfix; ninguna aplicación nueva en producción. Datos de preflight registrados en `8db8e89`: PostgreSQL 17.4.1, Phase 2E aplicada y Phase 2F ausente; **no reejecutados en esta tarea**. Resultado local posterior: **149 PASS** (59 en 6 archivos Phase 2F/webhook/gateway/elegibilidad + 90 en payouts/integridad/concurrencia), incluido PostgreSQL 17; las cifras históricas 32/32 y 70/70 quedaron superadas. Validación estática local (`server/paymentGatewayMigration.test.mjs`): **2/2**, sin PGlite, reejecutada en esta tarea. El cron permanece suspendido y el Edge endurecido no se ha desplegado. `payment_events` histórico sigue clasificado como **DDL NOT RECOVERABLE** (D-012); la reproducibilidad completa y la instalación limpia están **bloqueadas**. **No habilitada para producción.**

Migraciones:

- `supabase/bootstrap/20261125080000_payment_events_operational_bootstrap.sql` — **nuevo bootstrap operativo local** (D-013), versionado en `b427b33`; SHA `3cfd569820783f70a221d81cc3f3c724ae09f45bb5c35d2c5aa34742fd64eb75`; no es DDL histórico.
- `supabase/migrations/20261125090000_phase2f_payment_events_jwt_admin_policy.sql` — **nueva policy admin JWT local** (D-013), versionada en `b427b33`; SHA `db56c1de35161953c5aa3d0b5c00b6dcd31f103d87834ac972558bdf2bfbceef`.
- `supabase/migrations/20261125100000_phase2f_payment_events_privilege_hotfix.sql` — integrada localmente desde `8db8e89`; enmendada en esta tarea para JWT-only; versionada en `b427b33`; SHA `97f2b9b0b22b75372e84fe0c897cb77840d2ca2f276a57f1b78baba54a24fd11`.
- `supabase/migrations/20261125120000_phase2f_payout_eligibility.sql` — modificada localmente en esta tarea (btrim); versionada en `be977ee`; SHA actual `829fc1ad393428f6ba2b06d09fe90a1f5ac6d041a66ca6798ac43f1015ccbf81`; SHA histórico `36ad7eb1c50435e1186390734dee3639abf503ac6dbfcd2ef73f764a61038103`.
- `supabase/migrations/20261125110000_payments_payment_gateway_id.sql` — **nueva migración local**, versionada en `d1f27d5`; declara `payment_gateway_id text` si falta, sin backfill ni índice.
- `supabase/migrations/20261127120000_phase2f_integrity_compatibility.sql` — integrada localmente desde el commit local `8db8e89` (no ancestro de `HEAD`); publicada en `6590914`; modificada localmente en esta tarea (btrim); versionada en `be977ee`; SHA actual `c4359026d93e7fc6168ce093a3505a876167daa9bfc0fe408ad893eaa7b1a9d1`; SHA histórico `9c60b6bb13d11c0e48b2f9e92e4e92d1937136267ec1cdd169efeee2a9a39adc`.
- `supabase/migrations/20261128120000_phase2f_integrity_enforcement.sql` — integrada localmente desde el commit local `8db8e89` (no ancestro de `HEAD`); publicada en `6590914`; modificada localmente en esta tarea (btrim); versionada en `be977ee`; SHA actual `34d2c850c022204bb142979c79dbffc1196d59794fa6da7a3d9ea6f67c14240d`; SHA histórico `bf6bc7c36f2c7fb2982a1916b8f88a917aad306c21c193cdf0590284915a2f30`.
- El archivo monolítico `20261127120000_phase2f_integrity_hardening.sql` fue reemplazado por el split; no aplicar.

`payment_events` no tiene `CREATE TABLE` en la cadena versionada; las migraciones de RLS/traceability asumen que existe. Está clasificado como **DDL NOT RECOVERABLE** (D-012). La hipótesis de aprovisionamiento fuera de la cadena versionada no está confirmada. No hay fuente fiable para reconstruir el DDL histórico. D-013 aprueba un **bootstrap operativo local** que no reconstruye ese DDL, no crea FK/índices secundarios/grants/policies (la PK `id` conserva su índice implícito) y no desbloquea clean-install; no se aplicó en producción.

Preflight productivo (solo lectura):

- PostgreSQL 17.4.1; Phase 2F no aplicada; Phase 2E aplicada (`20261124183450`).
- 102 `payment_events`: 5 `success` (4 webhook, 1 migration); 5 `payments` (4 `pending/CLP`, 1 `succeeded/USD`); 0 `succeeded/CLP`; 0 `processing/completed`; 0 elegibles; todos `payment_gateway_id` nulos; eventos `success` huérfanos; sin backfill.
- Índice `payment_events_success_payment_once` válido y coincidente; sin duplicados ni `success` con `payment_id` nulo/vacío.
- `payment_events` permite INSERT autenticado por policy permisiva y grants de escritura; el hotfix cierra esa vía.
- `payments` tiene grants amplios, incluido `TRUNCATE`; el hotfix revoca solo `TRUNCATE`.
- Los dashboards admin leen `payment_events` como `authenticated`: `FunnelDashboard.tsx:155`, `analytics.tsx:208`. La evidencia documentada menciona `Enable select for admins v2` (`profiles.user_id`) y `Admins can view all payment events` (`profiles.id`). D-013 reemplaza esa autoridad por una única policy JWT `security_platform_admin()` y elimina las policies legacy con `profiles`; `2F-2b` conserva SELECT `authenticated`. El estado real de producción no se verificó.

**Estados de preflight:** el preflight de solo lectura está **registrado en `8db8e89`** (§5.7), pero **no fue reejecutado en esta tarea**. La revalidación pre-aplicación de índice, tipo/duplicados de gateway y datos legacy está **pendiente**: confirmar que siguen en las condiciones registradas, revalidar antes de aplicar migraciones y obtener autorización específica para la intervención productiva. No se ejecutó SQL remoto en esta tarea.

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

- **Hotfix:** enmendado localmente en esta tarea sobre la integración de `8db8e89`. Usa autoridad JWT-only, exige una única policy SELECT `TO authenticated` con expresión exacta `public.security_platform_admin()`, rechaza policies legacy con `profiles` y no depende de `profiles.user_id`. Cierra escrituras cliente en `payment_events`, conserva SELECT admin bajo RLS y revoca `TRUNCATE` en `payments`. Resultado local posterior **149 PASS**. Preflight registrado en `8db8e89` (no ancestro de `HEAD`); pendiente revalidación pre-aplicación y autorización.
- **Gateway:** nueva migración local `20261125110000_payments_payment_gateway_id.sql`; no aplicada. Hace reproducible la columna desde cero, pero no verificó el esquema remoto.
- **2F-2a (compatibilidad):** integrada localmente desde el commit local `8db8e89` (no ancestro de `HEAD`); publicada en `6590914` y modificada localmente (btrim) en commits locales de este paquete, con pruebas locales. El RPC promueve eventos legacy, el handler falla cerrado si el `23505` no corresponde a evidencia canónica y el webhook legacy sigue funcionando. Preflight registrado en `8db8e89`; pendientes revalidación pre-aplicación y aplicación.
- **2F-2b (enforcement):** integrada localmente desde el commit local `8db8e89` (no ancestro de `HEAD`); publicada en `6590914` y modificada localmente (btrim) en commits locales de este paquete, con pruebas locales. El bypass directo de `payout_eligible=true` sin evidencia canónica queda bloqueado por trigger; el INSERT directo de `success` queda bloqueado; SELECT admin se conserva. Requiere backend nuevo. La fabricación vía RPC como `service_role` queda aceptada por Modelo A y registrada como R-15.
- **`payment_events`:** **DDL histórico NOT RECOVERABLE** (D-012). La hipótesis de aprovisionamiento fuera de la cadena versionada no está confirmada. D-013 crea un bootstrap operativo local sin reconstruir el DDL histórico; la reproducibilidad completa y la instalación limpia siguen bloqueadas. El bootstrap no se aplicó en producción. `appointments` y `profiles.user_id` tampoco tienen DDL versionado; el hotfix ya no depende de `profiles.user_id`.

**No habilita producción.** Pendientes operativos: revalidación pre-aplicación de índice y datos legacy, respaldo, ventana, autorización específica, aplicación de migraciones y verificación posterior. Sin staging no se probó contra una copia real de producción.

Riesgos residuales adicionales:

- `service_role` comprometido puede invocar el RPC y fabricar evidencia canónica; aceptado fuera del modelo de amenaza de Phase 2F;
- admin o propietario de la BD comprometidos quedan fuera de alcance;
- Phase 2F no demuestra criptográficamente el origen Mercado Pago; depende de la verificación HMAC/API del backend;
- sin staging: la migración y los triggers no se probaron contra una copia real de producción;
- índice único: el estado válido y sin duplicados está **reportado en `8db8e89`**, no revalidado en esta tarea; `CREATE UNIQUE INDEX IF NOT EXISTS` no reemplaza un índice homónimo con otra definición y requiere preflight/reconciliación;
- `payment_events` histórico es **DDL NOT RECOVERABLE** (D-012); la hipótesis de aprovisionamiento fuera de Git no está confirmada; la reproducibilidad completa está bloqueada. D-013 crea un bootstrap operativo local explícitamente no histórico, no aplicado en producción, que no desbloquea clean-install;
- `appointments` y `profiles.user_id` tampoco tienen DDL versionado; `appointments` sigue bloqueando la instalación limpia, mientras que el hotfix y la policy admin ya no dependen de `profiles.user_id`;
- RLS de `payment_events` conserva SELECT para `authenticated`; el hotfix cierra escrituras cliente y `2F-2b` mantiene SELECT para dashboards admin. La policy admin JWT exige una única policy SELECT con `security_platform_admin()` y rechaza policies legacy con `profiles`; el estado real de producción no se verificó;
- los dashboards admin (`FunnelDashboard.tsx:155`, `analytics.tsx:208`) dependen de SELECT `authenticated`; cualquier revocación total de SELECT es una regresión;
- `payments` conserva grants amplios de INSERT/UPDATE/DELETE para clientes además de RLS; el hotfix solo retira `TRUNCATE`. Endurecer el resto es deuda separada;
- PostgreSQL 17 local validado con Docker; sigue sin staging ni copia real de producción;
- si cambia `metadata.provider_payment_id` o `metadata.source`, la reconciliación deja de funcionar;
- pago preexistente por booking: el webhook no convierte a `succeeded` un pago ya existente para el mismo booking; el flujo canónico actual no crea el pago antes del webhook, pero es deuda a vigilar;
- sin backfill: los históricos permanecen no elegibles; cualquier backfill requiere evidencia de Mercado Pago y aprobación separada;
- cron inactivo: el sistema no paga automáticamente mientras no se autorice.

**Decisión asociada:** D-002, D-003, D-004, D-005, D-011, D-012, D-013.

---

## 6. Matriz de migraciones y SQL

**Fase 2E:** aplicada en producción. SHA autorizado/aplicado `2f0418020ca44d59402f801d8e59a761a853f02937ee7e3d3aaf88b0b9923d2d`; versión remota `20261124183450`; reconciliada en Git mediante `8f79b20`.  
**Fase 2F:** integración local desde el commit local `8db8e89` (no ancestro de `HEAD`); `2F-2a`/`2F-2b` publicadas en `6590914` y modificadas localmente (btrim) en commits locales de este paquete; hotfix, gateway y handler versionados en commits locales de este paquete; ninguna aplicación nueva en producción.

| Elemento | Commit | SHA/registro remoto | Estado Git | Estado producción | Efecto | Decisión |
|---|---|---|---|---|---|---|
| `20261124183450_phase2e_rpc_privilege_hardening.sql` | `8f79b20` | `2f0418020ca44d59402f801d8e59a761a853f02937ee7e3d3aaf88b0b9923d2d` / `20261124183450` | Versionada y reconciliada | **Aplicada** | Revoca EXECUTE de RPC financieras; conserva `service_role` | D-004 |
| `supabase/bootstrap/20261125080000_payment_events_operational_bootstrap.sql` | — | `3cfd569820783f70a221d81cc3f3c724ae09f45bb5c35d2c5aa34742fd64eb75` | Bootstrap operativo local; `b427b33` | **No aplicado** | Crea/valida `payment_events` operativa si falta; sin FK, índices secundarios, grants ni policies (PK `id` con índice implícito) | D-013 |
| `20261125090000_phase2f_payment_events_jwt_admin_policy.sql` | — | `db56c1de35161953c5aa3d0b5c00b6dcd31f103d87834ac972558bdf2bfbceef` | Nueva policy local; `b427b33` | **No aplicada** | Elimina policies legacy con `profiles`; crea SELECT admin JWT exacta | D-013 |
| `20261125100000_phase2f_payment_events_privilege_hotfix.sql` | — | `97f2b9b0b22b75372e84fe0c897cb77840d2ca2f276a57f1b78baba54a24fd11` | Enmendada localmente; `b427b33` | **No aplicada** | JWT-only; valida policy exacta; cierra escrituras cliente; revoca TRUNCATE en payments | D-004, D-011, D-013 |
| `20261125120000_phase2f_payout_eligibility.sql` | `91926b5` (rama fuente) | `829fc1ad393428f6ba2b06d09fe90a1f5ac6d041a66ca6798ac43f1015ccbf81` (actual); histórico `36ad7eb1c50435e1186390734dee3639abf503ac6dbfcd2ef73f764a61038103` | Modificada localmente (btrim); `be977ee` | **No aplicada** | Elegibilidad de payout, triggers y guardia | D-003, D-004, D-005 |
| `20261125110000_payments_payment_gateway_id.sql` | — | — | Nueva migración local; `d1f27d5` | **No aplicada** | Declara `payment_gateway_id text` si falta; sin backfill ni índice | D-004 |
| `20261127120000_phase2f_integrity_compatibility.sql` | — | `c4359026d93e7fc6168ce093a3505a876167daa9bfc0fe408ad893eaa7b1a9d1` (actual); histórico `9c60b6bb13d11c0e48b2f9e92e4e92d1937136267ec1cdd169efeee2a9a39adc` | Publicada en `6590914`; modificada localmente (btrim); `be977ee` | **No aplicada** | RPC, helpers, FOR UPDATE e idempotencia; compatible con webhook legacy | D-004, D-011 |
| `20261128120000_phase2f_integrity_enforcement.sql` | — | `34d2c850c022204bb142979c79dbffc1196d59794fa6da7a3d9ea6f67c14240d` (actual); histórico `bf6bc7c36f2c7fb2982a1916b8f88a917aad306c21c193cdf0590284915a2f30` | Publicada en `6590914`; modificada localmente (btrim); `be977ee` | **No aplicada** | Guard de success, inmutabilidad, evidencia canónica y revokes; preserva SELECT admin | D-004, D-011 |
| `docs/security/sql/01`–`06` | — | — | Referencia histórica; no presente en el árbol actual | No aplicados | Contención histórica | D-008 |

**Regla operativa:** Fase 2E no se reaplica. Fase 2F no se aplica sin respaldo, ventana, revalidación pre-aplicación de índice/datos/RLS, verificación posterior y autorización registrada. Orden local aprobado para pruebas: preflight de `payment_events`/índice/gateway → bootstrap operativo D-013 → policy JWT → hotfix → gateway → elegibilidad → `2F-2a` → backend con RPC → verificación del backend → `2F-2b`. El bootstrap D-013 no es DDL histórico y no se aplica en producción sin autorización específica. No modificar el orden de migraciones existente sin autorización.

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
| `zz_reconcile_payment_confirmation(uuid)` | Confirmación de pago | Solo `service_role` | Definida en Fase 2F-2a; no aplicada |
| `record_webhook_payment_event(text,numeric,uuid,uuid,jsonb)` | Inserta/promueve evidencia canónica; `service_role` puede fabricarla | Solo `service_role`; operación privilegiada | Definida en Fase 2F-2a; no aplicada; riesgo residual R-15 aceptado por D-011 |

**Nota:** el servidor usa `service_role` para el flujo canónico. Fase 2E ya está aplicada; la verificación de solo lectura debe confirmar que el servidor conserva `service_role` y que los clientes no tienen EXECUTE. Bajo Modelo A, `record_webhook_payment_event()` no pretende probar criptográficamente el origen Mercado Pago; la autenticidad se verifica antes en el backend.

---

## 8. Estado del cron y del payout

| Elemento | Estado actual | Evidencia | Decisión |
|---|---|---|---|
| Cron `weekly-payouts` | **Suspendido** | Confirmación del usuario; Fase 2F lo describe inactivo | No reactivar sin D-002/D-004 |
| Edge `process-weekly-payouts` | v27 desplegada, incompatible | Fase 2C/2E/2F | No desplegar el endurecido |
| Trigger manual `/api/admin/trigger-payout` | Roto (401) | Fase 2E | No usar |
| `payout_logs` | 0 en snapshot histórico | Fase 2C/2D | No usar como prueba de ausencia |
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
| R-10 | Fase 2F no aplicada | P1 | Abierto | Respaldo, ventana, revalidación pre-aplicación de índice/datos, aplicación y autorización |
| R-11 | Secreto embebido en comando de cron | P1 | Abierto | Rotar y recrear sin secreto en texto plano |
| R-12 | Pago real histórico no conciliado | P1 | Abierto | Reconciliación Mercado Pago |
| R-13 | Legacy sin aislamiento completo | P1 | Abierto | Ejecutar plan de aislamiento |
| R-14 | **2F-2a:** evento `success` de cliente puede ocupar el índice único antes del webhook; `23505` tratado como duplicado benigno sin canonicalizar ni completar elegibilidad | P0 | **Mitigado en pruebas locales; no aplicado** | Hotfix cierra escrituras cliente; promoción legacy en RPC + handler fail-closed; aplicar y verificar en producción |
| R-15 | **2F-2b / Modelo A:** `service_role` puede invocar el RPC privilegiado y fabricar evidencia canónica; el bypass directo de `payout_eligible` sin evidencia queda bloqueado | P1 | **Aceptado — fuera de alcance** | D-011: `service_role` es frontera de confianza; documentar y monitorear; SELECT admin conservado |
| R-16 | **`payment_events` DDL histórico NOT RECOVERABLE:** no existe DDL histórico versionado; baseline histórico no aprobado; `appointments` no versionado | P0 | Abierto; bootstrap operativo local D-013 aprobado para pruebas | D-012/D-013; el bootstrap no es histórico ni se aplicó en producción; clean-install sigue bloqueado; autoridad admin JWT ya definida; producción no verificada |

---

## 10. Aprobaciones requeridas

| Acción | Autorizador | Estado |
|---|---|---|
| Verificar privilegios efectivos de Fase 2E (solo lectura) | Founder + ops | Pendiente |
| Aprobar Modelo A y cerrar hotfix + 2F-2a/2F-2b en pruebas locales | Founder | **Aprobado** (D-011); aplicación pendiente |
| Aprobar bootstrap operativo local de `payment_events` y su posición antes del hotfix | Founder + DB | **Aprobado para pruebas locales** (D-013); no aplicado en producción |
| Aprobar autoridad admin JWT de `payment_events` y eliminación de policies legacy con `profiles` | Founder | **Aprobado para pruebas locales** (D-013); no aplicado en producción |
| Aprobar tratamiento de `appointments` como dependencia no versionada | Founder + DB | Pendiente; `profiles.user_id` ya no es dependencia del hotfix |
| Commit/push de la migración de integridad y cambios de webhook | Founder + ops | Pendiente |
| Revalidación pre-aplicación de índice/datos legacy (preflight registrado en `8db8e89`; no reejecutado) | Founder + DB | Pendiente |
| Aplicar migraciones Fase 2F | Founder + ops | Pendiente |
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

- No hubo acceso de escritura a producción ni acceso a staging durante la consolidación; el único acceso productivo citado es el preflight de solo lectura registrado en `8db8e89` (§5.7). Esta tarea no accedió a producción ni reejecutó ese preflight.
- La suite histórica reportada en `8db8e89` se ejecutó con PGlite y PostgreSQL 17 local (`postgres:17-alpine`); no sustituye producción. En esta revisión se ejecutó la suite local posterior: **149 PASS** (59 + 90), incluido PostgreSQL 17.
- No se verificó el estado remoto de migraciones, cron, Edge Functions ni secretos.
- Las migraciones de integridad `2F-2a`/`2F-2b` fueron publicadas en `6590914` y modificadas localmente (btrim) en commits locales de este paquete; el hotfix, el gateway y los cambios de webhook fueron integrados localmente desde el commit local `8db8e89` (no ancestro de `HEAD`) y están versionados en este paquete; la migración de elegibilidad también fue modificada localmente (btrim) en commits locales de este paquete. En esta tarea se agregaron localmente el bootstrap operativo D-013 y la policy JWT, y se enmendó el hotfix. `payment_events` histórico es **DDL NOT RECOVERABLE** (D-012); la hipótesis de aprovisionamiento fuera de Git no está confirmada; el bootstrap D-013 no es DDL histórico, no se aplicó en producción y no desbloquea clean-install; el estado de producción no se verificó en esta tarea.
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
