# Production Migration Reconciliation — LegalUp

**Clasificación:** interno y confidencial<br>
**Fecha:** 8 de diciembre de 2026<br>
**Proyecto:** `lgxsfmvyjctxehwslvyw` (`us-west-1`, PostgreSQL 17.4.1.054)<br>
**Rama de trabajo:** `fix/prospecting-reliability-phase-2`<br>
**Alcance:** inventario verificable de las 124 migraciones locales contra el ledger histórico de 119 filas de `supabase_migrations.schema_migrations`<br>
**Modo:** auditoría read-only. **No se aplicaron migraciones, no se modificaron datos, policies, roles, grants ni credenciales.**

> **Veredicto: `BLOCKED — INCOMPLETE EVIDENCE`.**
>
> El inventario de archivos locales está completo (124/124) y la comparación de versiones/nombres está cerrada, pero la evidencia no es reproducible con el rol auditor: no existe `/tmp/uplegal-auditor-password`, `$HOME/.pgpass` ni `$HOME/.pg_service.conf`; las variables `PG*`/`SUPABASE_DB_PASSWORD`/`SUPABASE_ACCESS_TOKEN` están unset; no hay `psql` ni `pg_isready`; y `SET LOCAL ROLE legalup_migration_auditor` falla con `42501`. Las lecturas de ledger/catálogo se hicieron mediante Supabase MCP administrativo read-only y se conservan como evidencia histórica, no como verificación del auditor. Además, 8 archivos locales son de 0 bytes y no tuvieron versión no vacía en Git ni en otros worktrees; varios objetos declarados en ledger no existen o están parcialmente presentes; B1.1 está fusionado en código pero no aplicado; y los 5 eventos `success` no tienen relación canónica con los 5 pagos. **No se declara producción READY.**

---

## 1. Resumen ejecutivo

- Migraciones locales: **124**.
- Filas en ledger de producción: **119**.
- Versiones locales presentes en ledger: **119**.
- Versiones solo-ledger: **0**.
- Coincidencias exactas versión + nombre: **114**.
- Versiones coincidentes con nombre distinto: **5**.
- Versiones locales sin fila en ledger: **5**.
- Archivos locales de 0 bytes: **8**, incluyendo los dos bootstraps `20240925185300_initial_schema.sql` y `20240925192000_init.sql`.
- Clasificación primaria:
  - `APPLIED_CONFIRMED`: **98**
  - `PARTIALLY_PRESENT`: **15**
  - `DUPLICATE_OR_DESTRUCTIVE_RISK`: **5**
  - `OBJECT_PRESENT_LEDGER_UNKNOWN`: **2**
  - `PENDING_VERIFIED`: **4**
  - `UNKNOWN`: **0**
  - `BLOCKED`: **0** como clasificación individual; el bloqueo aplica al veredicto global por evidencia incompleta.
- Suma de control: **98 + 15 + 5 + 2 + 4 = 124**.
- El ledger de 119 filas es **histórico**: fue leído con MCP administrativo read-only y no puede reproducirse hoy con `legalup_migration_auditor`.

### Hallazgos que impiden declarar cierre

1. **Phase 2F hotfix no aplicado.** `anon` y `authenticated` conservan `SELECT`, `INSERT`, `UPDATE`, `DELETE` y `TRUNCATE` sobre `public.payment_events`; además conservan `TRUNCATE` sobre `public.payments`. RLS no cubre `TRUNCATE`. Es una brecha de escritura cliente que el hotfix `20261125100000` debía cerrar.
2. **Phase 2F elegibilidad no aplicada.** Faltan `payments.confirmed_at`, `confirmation_source`, `payout_eligible`, el constraint `payments_payout_eligible_guard`, las funciones `zz_*` y los triggers asociados.
3. **Phase 2F compatibilidad parcial/manual.** No está en ledger, pero el índice `payment_events_success_payment_once` existe; las funciones `zz_reconcile_payment_confirmation` y `record_webhook_payment_event` no existen. No debe re-ejecutarse sin reconciliar ese objeto huérfano.
4. **Phase 2F enforcement no aplicado.** Faltan constraints, funciones, triggers e índice webhook de `20261128120000`.
5. **B1.1 no aplicado.** El commit `1a97a45` está fusionado en `main` y es ancestro del HEAD, pero `20261113000000` no aparece en `supabase_migrations.schema_migrations`; faltan las 10 tablas `service_order_*`, el bucket `service-payment-proofs` y `service_orders_status_gate`. El código está fusionado; la migración no está desplegada.
6. **Drift legacy confirmado.** La tabla `ratings` no existe y las funciones `get_rating_stats`/`update_lawyer_rating` no existen, aunque `20241007200000` y `20241007200100` están en ledger. Producción usa `reviews`, sin migración local que la cree, sin unique `(lawyer_id, client_id)` y con policies SELECT permisivas que incluyen `USING (true)`. La migración histórica `20241007200100_fix_ratings_relationships.sql` (50 líneas, eliminada en `c5ce1f5`) referenciaba `profiles.reviews`, columna inexistente.
7. **Funciones/columnas legacy ausentes.** `get_lawyer_earnings`, `increment_lawyer_balance`, `profiles.balance`, `profiles.case_count`, `get_columns_info`, `column_exists` y `get_profile_columns` están en migraciones con ledger exacto pero no en catálogo.
8. **Bootstraps irrecuperables.** Los archivos vacíos impiden reconstruir el DDL exacto de la base inicial; solo el ledger acredita que fueron registrados.
9. **Anomalías de ledger.** Hay nombres duplicados (`chat_analytics`, `harden_google_integrations_token_access`), un nombre vacío y cinco nombres locales distintos del nombre remoto.
10. **Riesgo de replay destructivo.** `20260915000003_subscription_events.sql` contiene `DROP TABLE IF EXISTS public.subscription_events`; no debe re-ejecutarse a ciegas.
11. **Credencial del auditor no disponible.** No existen `/tmp/uplegal-auditor-password`, `$HOME/.pgpass`, variables `PG*`, `SUPABASE_DB_PASSWORD` ni `SUPABASE_ACCESS_TOKEN`; no hay `psql`/`pg_isready`; el keychain no contiene los servicios exactos `legalup_migration_auditor`, `upLegal`, `upLegal-Production` ni `supabase`. El rol auditor no puede autenticarse.
12. **Vacías no recuperables.** Los 8 archivos de 0 bytes nunca tuvieron una versión no vacía en Git: se revisaron el árbol actual, los otros 4 worktrees, 319 commits inalcanzables y 230 blobs inalcanzables, sin encontrar una copia con contenido. Los 6 bootstraps/storage se añadieron vacíos en `2bd39c2`; los 2 placeholders, en `c5ce1f5`. No se reconstruyó su DDL.
13. **Drift de esquema en pagos.** `public.payments.currency` tiene default `'usd'` en producción, mientras `20240927020000_create_payments_tables.sql` define `DEFAULT 'CLP'`; ninguna migración local posterior cambia ese default. Además, `payment_gateway_id` existe en producción pero no es creada por una migración local identificada.
14. **Relación evento-pago no demostrada.** Los 5 eventos `success` no matchean los 5 pagos por `payment_gateway_id`, `payments.id::text` ni `metadata->>'provider_payment_id'`. El único pago `succeeded` (77,000 `usd`) y el evento no canónico de 77,000 coinciden en monto y fecha, pero no existe una clave que pruebe identidad; no se usa para reconciliar.

---

## 2. Metodología y límites de evidencia

### Fuentes usadas

- Archivos locales en `supabase/migrations/` (124 archivos).
- Ledger histórico: `supabase_migrations.schema_migrations` (119 filas), leído una vez con MCP administrativo read-only; no reproducido con el auditor.
- Catálogo de producción: `pg_tables`, `pg_attribute`, `pg_proc`, `pg_trigger`, `pg_policies`, `pg_indexes`, `pg_constraint`, `storage.buckets`, `has_table_privilege`.
- Datos read-only de `payments`, `payment_events` y `reviews`: conteos, identificadores, estados, montos, divisas, `payout_status`, `payment_gateway_id` y joins de reconciliación; sin PII; leídos con MCP administrativo, no con auditor.
- Documentos existentes en `docs/security/`, `docs/FASE-2-DATA-LEGACY-CONSOLIDATION-AUDIT.md` y `docs/services/`.

### Límites

- **Rol auditor no reproducible.** No existe `/tmp/uplegal-auditor-password`; tampoco `$HOME/.pgpass`. Las variables `PGPASSWORD`, `PGHOST`, `PGPORT`, `PGDATABASE`, `PGUSER`, `SUPABASE_DB_PASSWORD` y `SUPABASE_ACCESS_TOKEN` están unset. No hay binarios `psql` ni `pg_isready`. `SET LOCAL ROLE legalup_migration_auditor` vía MCP falla con `42501: permission denied to set role "legalup_migration_auditor"`.
- **Búsqueda de credenciales.** `rg -l` encontró el nombre `legalup_migration_auditor` en este documento y referencias en `docs/PRODUCTION-DB-RECOVERY.md` y tests de otros worktrees, pero ningún valor de credencial. `.env.local` contiene claves de service role/MercadoPago, pero no credencial de auditor/DB; `.env.development.local` solo define `VITE_API_BASE_URL`; `.env.build` no aporta credenciales. No se imprimieron valores. En keychain no se encontraron los servicios exactos `legalup_migration_auditor`, `upLegal`, `upLegal-Production` ni `supabase`; `op` CLI no está instalado. `docs/PRODUCTION-DB-RECOVERY.md` no contiene URI con contraseña ni asignación literal de contraseña.
- **Lectura administrativa read-only.** El ledger, el catálogo y los conteos agregados se leyeron con Supabase MCP administrativo, sin DDL/DML, pero no con el rol auditor. Esta desviación se registra para no atribuir la evidencia al auditor y no se usa como sustituto del ledger.
- **RLS.** El auditor ve `0` filas en `payments` y `payment_events`; cero filas no prueba ausencia de datos ni de objetos. Las comprobaciones se hicieron sobre catálogo; los conteos agregados son administrativos.
- **Objetos no exhaustivos.** Para las filas `APPLIED_CONFIRMED` se usó ledger exacto más comprobaciones de catálogo representativas; no se verificó objeto por objeto cada policy, índice y trigger de cada migración.
- **Archivos vacíos.** No se puede recuperar el DDL de los 8 archivos de 0 bytes desde la base de datos; el ledger solo acredita versión/nombre. Git tampoco contiene una versión no vacía.

### Criterios de clasificación

- `APPLIED_CONFIRMED`: versión y nombre exactos en ledger; sin evidencia de objeto faltante o drift de esquema no explicado por una migración posterior.
- `PENDING_VERIFIED`: migración local sin fila en ledger y objetos esperados ausentes.
- `PARTIALLY_PRESENT`: hay evidencia parcial; el ledger existe pero algún objeto falta o el esquema observado diverge, el archivo local está vacío, o el ledger no existe pero algún objeto sí está presente.
- `OBJECT_PRESENT_LEDGER_UNKNOWN`: el objeto existe, pero la asociación exacta con la fila de ledger es ambigua por nombre vacío o nombre distinto.
- `DUPLICATE_OR_DESTRUCTIVE_RISK`: duplicado de contenido/versión o replay destructivo.
- `UNKNOWN`: no se pudo verificar ni ledger ni objeto.
- `BLOCKED`: comprobación requerida imposible con los permisos/credenciales actuales.

---

## 3. Comparación local vs ledger

### 3.1 Conteos

| Métrica | Valor |
|---|---:|
| Archivos locales | 124 |
| Versiones locales únicas | 124 |
| Filas ledger | 119 |
| Coincidencias exactas versión + nombre | 114 |
| Versión coincide, nombre distinto | 5 |
| Local-only | 5 |
| Ledger-only | 0 |
| Archivos de 0 bytes | 8 |

El ledger de 119 filas es histórico y no reproducible con el auditor en este entorno. La comparación de versiones y nombres sigue siendo válida como inventario, pero **no** acredita una re-verificación independiente. Las 5 local-only y las 8 vacías explican la diferencia 124 vs 119.

### 3.2 Versiones locales sin ledger

1. `20261113000000_services_b1_1_orders_rls_storage`
2. `20261125100000_phase2f_payment_events_privilege_hotfix`
3. `20261125120000_phase2f_payout_eligibility`
4. `20261127120000_phase2f_integrity_compatibility`
5. `20261128120000_phase2f_integrity_enforcement`

La última fila del ledger es `20261124183450 phase2e_rpc_privilege_hardening`. Todo lo posterior es local-only.

### 3.3 Versiones con nombre distinto

| Versión | Nombre local | Nombre en ledger | Estado |
|---|---|---|---|
| `20240925192000` | `init` (0 bytes) | `fix_storage` | `PARTIALLY_PRESENT` |
| `20260812214712` | `remote_placeholder` (0 bytes) | `chat_analytics` | `PARTIALLY_PRESENT` |
| `20260824011603` | `remote_placeholder` (0 bytes) | `add_claims_to_ai_document_analyses` | `PARTIALLY_PRESENT` |
| `20260923000000` | `ai_core_authorities` | `<vacío>` | `OBJECT_PRESENT_LEDGER_UNKNOWN` |
| `20261013000000` | `blog_post_views_reader` | `harden_google_integrations_token_access` | `OBJECT_PRESENT_LEDGER_UNKNOWN` |

### 3.4 Nombres duplicados en ledger

- `chat_analytics`: `20260812000000` y `20260812214712`.
- `harden_google_integrations_token_access`: `20261013000000` y `20261019000000`.
- `create_ratings_table`: `20241007200000` y `20241007200100` (versiones distintas, mismo nombre).
- `ai_case_draft_versions`: `20261017212650` y `20261020000000` (contenido idéntico, SHA-256 igual).

---

## 4. Evidencia de catálogo

### 4.1 Tablas

- Tablas esperadas por migraciones locales: **56**.
- Presentes: **46**.
- Ausentes: **10**, todas de B1.1:
  - `service_orders`
  - `service_order_assignments`
  - `service_order_quotes`
  - `service_order_acceptances`
  - `service_order_payments`
  - `service_order_documents`
  - `service_order_analyses`
  - `service_order_revisions`
  - `service_order_events`
  - `service_order_retention_actions`
- Producción contiene tablas legacy no representadas en las migraciones locales, incluyendo `reviews`, `lawyers`, `company_*`, `ai_documents`, `ai_document_analyses`, `ai_chat_messages`, `page_views` y otras. No se asume que esas tablas provengan de estas migraciones.

### 4.2 Buckets

| Bucket | Estado |
|---|---|
| `ai-documents` | Presente; privado; límite 20 MB; solo `application/pdf`. |
| `service-payment-proofs` | **Ausente**. |

### 4.3 Phase 2F

| Objeto | Estado |
|---|---|
| `payments.confirmed_at` | Ausente |
| `payments.confirmation_source` | Ausente |
| `payments.payout_eligible` | Ausente |
| `payments_payout_eligible_guard` | Ausente |
| `payment_events_success_source_guard` | Ausente |
| `enforce_payout_eligibility` | Ausente |
| `record_webhook_payment_event` | Ausente |
| `zz_reconcile_payment_confirmation` | Ausente |
| `zz_confirm_payment_from_event` | Ausente |
| `zz_protect_payments_authority` | Ausente |
| `zz_canonicalize_payment_gateway` | Ausente |
| `zz_reconcile_payment_after_write` | Ausente |
| `zz_guard_payment_events_insert` | Ausente |
| `zz_protect_canonical_payment_events` | Ausente |
| `zz_enforce_payment_canonical_evidence` | Ausente |
| triggers `zz_*` | Ausentes |
| `payment_events_success_payment_once` | **Presente** (sin ledger) |
| `payment_events_success_webhook_idx` | Ausente |
| `payments_payout_queue_idx` | Ausente |

#### Esquema y datos observados para Phase 2F

| Hecho observado | Valor | Implicación |
|---|---:|---|
| `payments` total | 5 | Muestra pequeña; no usar para generalizar. |
| `payments.currency = 'CLP'` | 4 | Compatible con el guard Phase 2F. |
| `payments.currency = 'usd'` | 1 | **Incompatible** con `currency = 'CLP'` del guard; no se corrige ni se backfillea. |
| `payments.currency` default | `'usd'` | Diverge de `DEFAULT 'CLP'` local; no explicado por migración local. |
| `payments.status = 'succeeded'` | 1 | El guard exige `succeeded` para elegibilidad. |
| `payments.payout_status = 'pending'` | 5 | Todos los pagos están pendientes de payout. |
| `payments.payment_gateway_id` no vacío | 0 | Ningún pago histórico tiene gateway; no serían elegibles sin reconciliación. |
| `payment_events` total | 103 | — |
| `payment_events.event_type = 'success'` | 5 | — |
| `success` con `status = 'completed'` | 5 | Compatible con el guard de evidencia. |
| `success` con `metadata->>'source' = 'webhook'` | 4 | 4 eventos con fuente webhook; ninguno coincide con los 5 pagos. |
| `success` no canónicos | 1 | `source='migration'`; `NOT VALID` no valida históricos; el trigger de enforcement sí bloquearía futuros. |
| `success` con `payment_id` nulo | 0 | — |
| `success` con match por `payments.payment_gateway_id` | 0 | El join canónico del reconciliador no encuentra ningún pago. |
| `success` con match por `payments.id::text` | 0 | Tampoco hay match por id de pago. |
| `success` con match por `payments.metadata->>'provider_payment_id'` | 0 | No hay match por metadata del pago. |
| `payment_events_success_payment_once` | Presente | Unique index parcial; impide duplicados `success` por `payment_id`. |
| `payments.currency` type | `character varying(3)` | El guard usa comparación textual `CLP`; `usd` no coincide. |

Compatibilidad de columnas: `payment_events.payment_id` es `text` y `payments.payment_gateway_id` es `text`, por lo que el join del reconciliador es compatible. `payment_events` no tiene columna `source`; el código usa `metadata->>'source'`, que existe en el esquema observado. `payments.id` es `uuid` y `zz_reconcile_payment_confirmation(p_payment_id uuid)` busca por `p.id`, sin cast conflictivo.

Los 5 eventos `success` tienen `payment_id` `146509806436`, `163859263051`, `176879485842`, `177100993758` y `177115743696`; **ninguno** coincide con los 5 pagos por `payment_gateway_id`, por `payments.id::text` ni por `metadata->>'provider_payment_id'`. El evento no canónico es `b1e8a3a4-139d-47a2-a3b4-171774e66968` (`source='migration'`, monto 77,000). El único pago `succeeded` es `d832f85e-2846-4588-a929-a400cf23601b` (77,000, `usd`, creado 2026-02-16 19:27:16 UTC); el evento de 77,000 fue creado el mismo día a las 21:49:31 UTC. La coincidencia de monto y fecha es una correlación, no una clave de identidad; no se usa para reconciliar ni para backfillear.

### 4.4 Privilegios y RLS de pagos

- `anon`, `authenticated` y `service_role` tienen `SELECT`, `INSERT`, `UPDATE`, `DELETE` y `TRUNCATE` sobre `payment_events`.
- `anon`, `authenticated` y `service_role` tienen `TRUNCATE` sobre `payments`.
- RLS está habilitado en `payment_events` y `payments`.
- Existe una policy de admin `Enable select for admins v2` en `payment_events` basada en `profiles.user_id` y `auth.uid()`, que satisface una precondición del hotfix.
- El hotfix **no está aplicado**: no revocó escritura cliente ni `TRUNCATE`.
- No se creó ninguna policy nueva y no se modificaron grants.

### 4.5 Drift legacy verificado

- `ratings`: **no existe**.
- `reviews`: existe; **1** fila, **1** aprobada, **1** lawyer distinto, **0** `client_id` nulos. No tiene unique constraint sobre `(lawyer_id, client_id)`; el único trigger es `update_reviews_updated_at`.
- `reviews` columnas: `id uuid PK DEFAULT uuid_generate_v4()`, `lawyer_id uuid NOT NULL`, `client_id uuid NULL`, `appointment_id uuid NOT NULL`, `rating integer NOT NULL CHECK (1..5)`, `comment text`, `status text NOT NULL DEFAULT 'pending' CHECK (pending/approved/rejected)`, `created_at timestamptz NOT NULL DEFAULT now()`, `updated_at timestamptz NOT NULL DEFAULT now()`.
- `reviews` constraints: PK `id`; FKs `appointment_id -> appointments(id) ON DELETE CASCADE`, `client_id -> profiles(id) ON DELETE CASCADE`, `lawyer_id -> profiles(id) ON DELETE CASCADE`; checks de rating y status; **sin** unique `(lawyer_id, client_id)`.
- `reviews` índices: `reviews_pkey(id)`, `idx_reviews_appointment_id`, `idx_reviews_client_id`, `idx_reviews_lawyer_id`; ningún índice único adicional.
- `reviews` RLS: habilitado, no forzado. Policies SELECT permisivas: `Enable read access for all users` con `USING (true)`, `Public can view reviews` y `Show only approved reviews` con `status='approved'`. Bajo semántica OR de policies permisivas, `USING (true)` deja sin efecto el filtro de aprobación. INSERT: `Enable insert for authenticated users only` (`auth.role()='authenticated'`) y `Public can insert reviews` (`true`). UPDATE: admin por `raw_user_meta_data->>'is_admin'` y `service_role`.
- `profiles.rating numeric DEFAULT 0` y `profiles.review_count integer DEFAULT 0` existen; `profiles.reviews` **no existe**.
- `calculate_lawyer_rating` y `increment_review_count` son `LANGUAGE sql`, **no** `SECURITY DEFINER`; `update_updated_at_column` es el trigger genérico.
- Ninguna migración local crea `reviews` ni esas funciones; `rg` solo las encuentra en código (`src/types/supabase.ts`, `ReviewPage.tsx`). `20241007200100_fix_ratings_relationships.sql` existió solo en historial (50 líneas) y fue eliminada en `c5ce1f5`; asignaba `profiles.reviews` y usaba `get_rating_stats`.
- `get_rating_stats`, `update_lawyer_rating`: **no existen**.
- `calculate_lawyer_rating(uuid)`: **existe**; `LANGUAGE sql`, retorna `ROUND(AVG(rating), 1)` sobre `reviews` con `status='approved'`.
- `increment_review_count(uuid)`: **existe**; `UPDATE profiles SET review_count = COALESCE(review_count,0)+1` por `id`.
- Código local: `src/services/ratingService.ts` usa `ratings` y `get_rating_stats`; `src/pages/ReviewPage.tsx` usa `reviews` y `calculate_lawyer_rating`; `LawyerReviewsSection.tsx` y admin usan `reviews`. Hay convivencia de dos contratos en el código, no una migración única.
- `get_lawyer_earnings`: **no existe**.
- `increment_lawyer_balance`: **no existe**.
- `profiles.balance`: **no existe**.
- `profiles.case_count`: **no existe**.
- `get_columns_info`, `column_exists`, `get_profile_columns`: **no existen**.
- `update_profile_verification`, `update_profile_rut`, `is_favorited`: existen.
- `study_start_year`, `study_end_year`, `education`, `university`, `rut`, `pjud_verified`: existen.
- `get_blog_post_views(text[])`: existe.
- `has_auth_password`: no existe porque `20261003000000` la elimina intencionalmente.
- `ai_subscriptions.unlimited_trial`: existe.
- `ai_case_drafts.document_settings`: existe.
- `profiles.terms_accepted_at`, `terms_version`, `privacy_acknowledged_at`, `privacy_version`: existen.
- `ai_document_analyses.claims`: existe.
- `payments.currency`: default de producción `'usd'`; `20240927020000_create_payments_tables.sql` define `DEFAULT 'CLP'`; ninguna migración local posterior cambia el default. Contiene 4 filas `CLP` y 1 `usd`.
- `payments.payment_gateway_id`: existe en producción con unique constraint `payments_stripe_session_id_key`; no hay migración local identificada que la cree. Asociación con ledger: desconocida.
- `payments` tiene índice único parcial `uniq_payments_booking_id`.
- `ai_documents` conserva defaults `status='pending'`, `analysis_status='none'` y la policy `ai_documents_insert_owned_reference`.
- `google_integrations` conserva policies de INSERT/UPDATE/DELETE; `20261019000000` elimina la policy SELECT y no crea reemplazo (default-deny intencional).

---

## 5. Pendientes y riesgos por migración

### 5.1 Bloqueantes Phase 2F

#### `20261125100000_phase2f_payment_events_privilege_hotfix.sql`
- Estado: `PENDING_VERIFIED` (sin ledger).
- Archivo: 2,799 bytes.
- Objetos esperados: revocación de `INSERT/UPDATE/DELETE/TRUNCATE` cliente en `payment_events`; `SELECT` solo para `authenticated` bajo policy admin; revocación de `TRUNCATE` cliente en `payments`.
- Evidencia: `anon` y `authenticated` conservan `SELECT/INSERT/UPDATE/DELETE/TRUNCATE` en `payment_events`; también `TRUNCATE` en `payments`. `RLS` está habilitado, pero no cubre `TRUNCATE`.
- Dependencias satisfechas: `payment_events` existe; `profiles.user_id` existe; policy `Enable select for admins v2` existe y usa `profiles.user_id`/`auth.uid()`.
- Riesgo: escritura directa cliente y truncado de ledger de pagos; `service_role` conserva escritura hasta aplicar Phase 2F-2b.
- Precondición: revisar que la revocación no rompa webhook legacy (`service_role` conserva grants); aplicar en transacción; verificar grants efectivos y que `authenticated` conserve solo SELECT esperado.

#### `20261125120000_phase2f_payout_eligibility.sql`
- Estado: `PENDING_VERIFIED` (sin ledger).
- Archivo: 10,376 bytes.
- Objetos ausentes: `payments.confirmed_at`, `payments.confirmation_source`, `payments.payout_eligible`, constraint `payments_payout_eligible_guard` y funciones/triggers `zz_*`.
- Dependencias: hotfix de privilegios; `payments` existente; `payment_events`; `security_platform_admin()`.
- Compatibilidad observada: el guard exige `status='succeeded'`, `confirmation_source='mercadopago_webhook'`, `payment_gateway_id` no vacío, `currency='CLP'`, `lawyer_id` y montos positivos. Hoy hay 5 pagos: 4 `CLP`, 1 `usd`, 0 con `payment_gateway_id` no vacío y 1 `succeeded`; **ningún histórico cumple elegibilidad completa**. La migración no hace backfill y deja `payout_eligible=false`.
- Drift: el default de `payments.currency` en producción es `'usd'`, no `'CLP'`; el registro `usd` no será elegible. No adaptar silenciosamente el contrato ni corregir datos en esta auditoría.
- Riesgo: payouts sin elegibilidad canónica; no hay defensa de autoridad ni reconciliación.
- Precondición: definir backfill de históricos (la migración no hace backfill); validar `payout_eligible=false` inicial; revisar `NOT VALID`; no modificar datos históricos sin plan aprobado.

#### `20261127120000_phase2f_integrity_compatibility.sql`
- Estado: `PARTIALLY_PRESENT` (sin ledger; índice presente; funciones ausentes).
- Archivo: 6,500 bytes.
- Evidencia: `payment_events_success_payment_once` existe; `zz_reconcile_payment_confirmation` y `record_webhook_payment_event` no existen; `payment_events_success_webhook_idx` no existe.
- Definición del índice existente: unique index sobre `public.payment_events(payment_id)` con `WHERE event_type='success' AND payment_id IS NOT NULL`.
- Datos compatibles: 5 eventos `success`, todos `completed`, 4 con `metadata->>'source'='webhook'`, 1 no canónico y 0 con `payment_id` nulo. El índice existente garantiza que no hay duplicados `success` por `payment_id`.
- Tipos: `payment_events.payment_id` y `payments.payment_gateway_id` son `text`; el join es compatible. `payments.id` es `uuid`; el parámetro `p_payment_id uuid` es compatible.
- Riesgo: objeto huérfano/manual sin ledger; re-ejecutar la migración puede chocar con el índice existente o crear estado inconsistente. El evento `success` no canónico no será reconciliado por el RPC y requerirá decisión explícita.
- Precondición: inspeccionar definición/propietario del índice; verificar duplicados de `success` por `payment_id`; decidir si se adopta el objeto con una migración forward o se elimina con autorización.

#### `20261128120000_phase2f_integrity_enforcement.sql`
- Estado: `PENDING_VERIFIED` (sin ledger).
- Archivo: 8,203 bytes.
- Objetos ausentes: `payment_events_success_source_guard`, `payments_payout_eligible_guard` de enforcement, funciones/triggers `zz_guard_payment_events_insert`, `zz_protect_canonical_payment_events`, `zz_enforce_payment_canonical_evidence`, índice `payment_events_success_webhook_idx`; revocación de `UPDATE/DELETE/TRUNCATE` a `service_role` sobre `payment_events`.
- Dependencias: compatibilidad `2F-2a`; datos canónicos válidos; hotfix y elegibilidad; backend nuevo invocando `public.record_webhook_payment_event()`.
- Datos: el `CHECK` de success se añade `NOT VALID`, por lo que no valida el evento histórico no canónico; el trigger sí bloquea nuevas inserciones directas de `success`. El índice webhook aún no existe.
- Riesgo: enforcement puede fallar o bloquear escrituras si el backend sigue insertando `success` con `service_role`; `service_role` conserva escritura hasta aplicar. El evento no canónico histórico queda fuera de la validación del `CHECK`, pero no se corrige.
- Precondición: desplegar backend que use el RPC; conteos de duplicados; validación de `payment_events`; plan de remediación; aplicar después de 2F-0/2F-1/2F-2a.

#### `20261113000000_services_b1_1_orders_rls_storage.sql`
- Estado: `PENDING_VERIFIED` (sin ledger).
- Archivo: 55,132 bytes, 1346 líneas; SHA-256 `dadf4428535b560caec4d921618d51fa653a11e6038335e2248d6c796e6e0e10`.
- Referencia exacta: commit `1a97a451f48209c1370fa136ee671fa359751b52` (`feat(services): add B1.1 orders schema and tests`, 2026-11-26 12:51:43 -0300), ancestro del HEAD y fusionado en `main`; el commit solo añade la migración y el test. Test: `server/services/orders.migration.test.mjs` (789 líneas).
- Producción: `20261113000000` **no aparece** en `supabase_migrations.schema_migrations`; no hay fila de ledger ni evidencia de despliegue de esta migración.
- Documentación normativa: `docs/services/BLOCK_1_IMPLEMENTATION_PLAN.md` §B1.1 (línea 807); `docs/services/BLOCK_1_B1.0_CONTRACTS.md`; `docs/services/SPRINT_2_TECHNICAL_DESIGN.md` §7.2–§7.11 como DDL ilustrativa sujeta a correcciones.
- Objetos ausentes: 10 tablas `service_order_*`, triggers de guardia, policies, `service_orders_status_gate`; bucket `service-payment-proofs` ausente.
- Dependencias presentes: `companies`, `service_inquiries`, `profiles`, `auth.users`.
- Riesgo: B1.1 no existe en producción; no hay órdenes, pagos, documentos ni retención B1.1.
- Precondición: revisar RLS/storage policies; crear bucket y límites; aplicar tablas en orden; no aplicar hasta resolver Phase 2F si el orden de negocio lo exige.

### 5.2 Drift legacy que no debe re-ejecutarse a ciegas

| Migración | Estado | Evidencia | Riesgo |
|---|---|---|---|
| `20241007200000_create_ratings_table` | `DUPLICATE_OR_DESTRUCTIVE_RISK` | Ledger exacto; `ratings`, `get_rating_stats`, `update_lawyer_rating` ausentes; `reviews` existe sin migración local que la cree; `calculate_lawyer_rating`/`increment_review_count` presentes sobre `reviews` | Duplicado de `20241007200100`; re-ejecutar crearía una tabla paralela a `reviews` |
| `20241007200100_create_ratings_table` | `DUPLICATE_OR_DESTRUCTIVE_RISK` | Ledger exacto; `ratings`, `get_rating_stats`, `update_lawyer_rating` ausentes; el trigger local asigna `profiles.reviews`, columna inexistente; `reviews` no tiene unique `(lawyer_id, client_id)` | Re-ejecutar fallaría o crearía drift; el fix histórico `20241007200100_fix_ratings_relationships.sql` fue eliminado en `c5ce1f5` |
| `20260915000003_subscription_events` | `DUPLICATE_OR_DESTRUCTIVE_RISK` | Ledger exacto; tabla presente | Contiene `DROP TABLE IF EXISTS`; replay destruye datos |
| `20261017212650_ai_case_draft_versions` | `DUPLICATE_OR_DESTRUCTIVE_RISK` | Ledger exacto; tabla presente; SHA idéntico a `20261020000000` | Duplicado idempotente; no re-ejecutar sin propósito |
| `20261020000000_ai_case_draft_versions` | `DUPLICATE_OR_DESTRUCTIVE_RISK` | Ledger exacto; tabla presente; SHA idéntico a `20261017212650` | Duplicado idempotente; no re-ejecutar sin propósito |

### 5.3 Archivos vacíos o placeholders

| Archivo | Ledger | Evidencia | Riesgo |
|---|---|---|---|
| `20240925184330_fix_storage_buckets.sql` | Exacto | 0 bytes | DDL no recuperable |
| `20240925184900_fix_storage_buckets_public_column.sql` | Exacto | 0 bytes | DDL no recuperable |
| `20240925185100_fix_storage_schema.sql` | Exacto | 0 bytes | DDL no recuperable |
| `20240925185300_initial_schema.sql` | Exacto | 0 bytes | Bootstrap no recuperable |
| `20240925185500_fix_permissions.sql` | Exacto | 0 bytes | DDL no recuperable |
| `20240925192000_init.sql` | `fix_storage` | 0 bytes | Bootstrap no recuperable; nombre local distinto |
| `20260812214712_remote_placeholder.sql` | `chat_analytics` | 0 bytes; `chat_events` existe | Contenido remoto no reconstruible; nombre duplicado |
| `20260824011603_remote_placeholder.sql` | `add_claims_to_ai_document_analyses` | 0 bytes; `claims` existe | Contenido remoto no reconstruible |

#### 5.3.1 Resolución individual de los 8 archivos vacíos

Los 8 archivos fueron revisados en el árbol actual, en los otros 4 worktrees (`upLegal-payout-hotfix`, `upLegal-payout-hotfix-v2`, `upLegal-subscriptions-isolated`, `upLegal-resend-remediation`), en todo el historial local (`git log --all -- <ruta>`), en los checkpoints `b4d9011`/`bdd5233`, en 319 commits inalcanzables y en 230 blobs inalcanzables. **Todas las copias y versiones encontradas son de 0 bytes; no existe una versión no vacía en ningún ref ni worktree local.** Las únicas coincidencias en commits inalcanzables apuntan al blob vacío `e69de29bb2d1d6434b8b29ae775ad8c2e48c5391`; la búsqueda de contenido en los 230 blobs inalcanzables no encontró los nombres buscados.

| Archivo | Estado en árbol | Historial Git | Resolución |
|---|---|---|---|
| `20240925184330_fix_storage_buckets.sql` | 0 bytes | Añadido vacío en `2bd39c2`; sin versión previa | **NO_RECUPERABLE_LOCAL**; solo ledger exacto |
| `20240925184900_fix_storage_buckets_public_column.sql` | 0 bytes | Añadido vacío en `2bd39c2`; sin versión previa | **NO_RECUPERABLE_LOCAL**; solo ledger exacto |
| `20240925185100_fix_storage_schema.sql` | 0 bytes | Añadido vacío en `2bd39c2`; sin versión previa | **NO_RECUPERABLE_LOCAL**; solo ledger exacto |
| `20240925185300_initial_schema.sql` | 0 bytes | Añadido vacío en `2bd39c2`; sin versión previa | **NO_RECUPERABLE_LOCAL**; bootstrap solo acreditado por ledger |
| `20240925185500_fix_permissions.sql` | 0 bytes | Añadido vacío en `2bd39c2`; sin versión previa | **NO_RECUPERABLE_LOCAL**; solo ledger exacto |
| `20240925192000_init.sql` | 0 bytes | Añadido vacío en `2bd39c2`; sin versión previa; ledger name `fix_storage` | **NO_RECUPERABLE_LOCAL**; bootstrap solo acreditado por ledger |
| `20260812214712_remote_placeholder.sql` | 0 bytes | Añadido vacío en `c5ce1f5`; sin versión previa; ledger name `chat_analytics` | **NO_RECUPERABLE_LOCAL**; DDL remoto no reconstruible |
| `20260824011603_remote_placeholder.sql` | 0 bytes | Añadido vacío en `c5ce1f5`; sin versión previa; ledger name `add_claims_to_ai_document_analyses` | **NO_RECUPERABLE_LOCAL**; DDL remoto no reconstruible |

No se creó SQL de reemplazo, no se rellenaron placeholders y no se editó el ledger. La única evidencia de aplicación es la fila histórica del ledger.

### 5.4 Objetos presentes con ledger ambiguo

| Migración | Ledger | Evidencia | Riesgo |
|---|---|---|---|
| `20260923000000_ai_core_authorities` | Versión exacta, nombre vacío | `ai_documents` defaults/policy y `increment_ai_usage_monthly` con guard presentes | No se puede asociar nombre exacto; no re-ejecutar sin revisar |
| `20261013000000_blog_post_views_reader` | `harden_google_integrations_token_access` | `get_blog_post_views` existe; nombre local distinto | El ledger asocia esa versión a otro nombre; posible migración remota distinta |
| `20261019000000_harden_google_integrations_token_access` | Exacto | Policies INSERT/UPDATE/DELETE presentes; la migración elimina la policy SELECT y **no crea reemplazo** (default-deny) | Nombre duplicado con `20261013000000`; ausencia de SELECT es intencional, no drift |

### 5.5 DML-only

- `20260913000001_promote_existing_admins_to_app_metadata`: ledger exacto. No hay perfiles `admin`/`superadmin`; el `UPDATE` no tuvo efecto observable. No es un bloqueo, pero el efecto de datos no es verificable con la evidencia actual.

---

## 6. Tabla completa de clasificación

| # | Migración local | Ledger | Clasificación | Evidencia / nota |
|---:|---|---|---|---|
| 1 | `20240523_create_contact_messages.sql` | `20240523` `create_contact_messages` | **APPLIED_CONFIRMED** | Ledger exact; `contact_messages` presente. |
| 2 | `20240925180000_initial_profiles.sql` | `20240925180000` `initial_profiles` | **APPLIED_CONFIRMED** | Ledger exact; `profiles` presente. |
| 3 | `20240925184330_fix_storage_buckets.sql` | `20240925184330` `fix_storage_buckets` | **PARTIALLY_PRESENT** | Archivo 0 bytes; DDL no recuperable; ledger exact. |
| 4 | `20240925184900_fix_storage_buckets_public_column.sql` | `20240925184900` `fix_storage_buckets_public_column` | **PARTIALLY_PRESENT** | Archivo 0 bytes; DDL no recuperable; ledger exact. |
| 5 | `20240925185100_fix_storage_schema.sql` | `20240925185100` `fix_storage_schema` | **PARTIALLY_PRESENT** | Archivo 0 bytes; DDL no recuperable; ledger exact. |
| 6 | `20240925185300_initial_schema.sql` | `20240925185300` `initial_schema` | **PARTIALLY_PRESENT** | Archivo 0 bytes; bootstrap no recuperable; ledger exact. |
| 7 | `20240925185500_fix_permissions.sql` | `20240925185500` `fix_permissions` | **PARTIALLY_PRESENT** | Archivo 0 bytes; DDL no recuperable; ledger exact. |
| 8 | `20240925192000_init.sql` | `20240925192000` `fix_storage` (nombre distinto) | **PARTIALLY_PRESENT** | Archivo 0 bytes; ledger name `fix_storage`; bootstrap no recuperable. |
| 9 | `20240925193200_add_stripe_columns.sql` | `20240925193200` `add_stripe_columns` | **APPLIED_CONFIRMED** | Ledger exact; APPLIED_CONFIRMED por ledger + spot checks. |
| 10 | `20240926220000_add_profiles_rls_policies.sql` | `20240926220000` `add_profiles_rls_policies` | **APPLIED_CONFIRMED** | Ledger exact; APPLIED_CONFIRMED por ledger + spot checks. |
| 11 | `20240926220001_fix_profiles_rls_policies.sql` | `20240926220001` `fix_profiles_rls_policies` | **APPLIED_CONFIRMED** | Ledger exact; APPLIED_CONFIRMED por ledger + spot checks. |
| 12 | `20240927000000_fix_profiles_rls.sql` | `20240927000000` `fix_profiles_rls` | **APPLIED_CONFIRMED** | Ledger exact; APPLIED_CONFIRMED por ledger + spot checks. |
| 13 | `20240927000100_fix_profiles_rls_conditions.sql` | `20240927000100` `fix_profiles_rls_conditions` | **APPLIED_CONFIRMED** | Ledger exact; APPLIED_CONFIRMED por ledger + spot checks. |
| 14 | `20240927020000_create_payments_tables.sql` | `20240927020000` `create_payments_tables` | **PARTIALLY_PRESENT** | Ledger exact; `payments` presente, pero `currency` default de producción es `'usd'` y el local define `'CLP'`; drift no explicado por migración posterior. |
| 15 | `20240927030000_add_lawyer_earnings_function.sql` | `20240927030000` `add_lawyer_earnings_function` | **PARTIALLY_PRESENT** | Ledger exact; `get_lawyer_earnings` ausente en catálogo. |
| 16 | `20240927040000_add_balance_to_profiles.sql` | `20240927040000` `add_balance_to_profiles` | **PARTIALLY_PRESENT** | Ledger exact; `profiles.balance` e `increment_lawyer_balance` ausentes. |
| 17 | `20240928150000_remove_stripe_columns.sql` | `20240928150000` `remove_stripe_columns` | **APPLIED_CONFIRMED** | Ledger exact; APPLIED_CONFIRMED por ledger + spot checks. |
| 18 | `20240928150500_remove_stripe_from_payments.sql` | `20240928150500` `remove_stripe_from_payments` | **APPLIED_CONFIRMED** | Ledger exact; APPLIED_CONFIRMED por ledger + spot checks. |
| 19 | `20240929150000_add_pjud_verified_column.sql` | `20240929150000` `add_pjud_verified_column` | **APPLIED_CONFIRMED** | Ledger exact; `pjud_verified` presente. |
| 20 | `20240929150001_create_update_profile_function.sql` | `20240929150001` `create_update_profile_function` | **APPLIED_CONFIRMED** | Ledger exact; APPLIED_CONFIRMED por ledger + spot checks. |
| 21 | `20240929150002_create_update_rut_function.sql` | `20240929150002` `create_update_rut_function` | **APPLIED_CONFIRMED** | Ledger exact; APPLIED_CONFIRMED por ledger + spot checks. |
| 22 | `20240929153000_add_rut_to_profiles.sql` | `20240929153000` `add_rut_to_profiles` | **APPLIED_CONFIRMED** | Ledger exact; `rut` presente. |
| 23 | `20240929160000_add_education_fields_to_profiles.sql` | `20240929160000` `add_education_fields_to_profiles` | **APPLIED_CONFIRMED** | Ledger exact; `education` presente. |
| 24 | `20240929170000_add_university_to_profiles.sql` | `20240929170000` `add_university_to_profiles` | **APPLIED_CONFIRMED** | Ledger exact; `university` presente. |
| 25 | `20240929170500_fix_university_column.sql` | `20240929170500` `fix_university_column` | **PARTIALLY_PRESENT** | Ledger exact; `university` presente; `column_exists`/`get_profile_columns` ausentes. |
| 26 | `20240929180000_add_study_years_to_profiles.sql` | `20240929180000` `add_study_years_to_profiles` | **APPLIED_CONFIRMED** | Ledger exact; `study_start_year`/`study_end_year` presentes. |
| 27 | `20240930140000_add_get_columns_info_function.sql` | `20240930140000` `add_get_columns_info_function` | **PARTIALLY_PRESENT** | Ledger exact; `get_columns_info` ausente. |
| 28 | `20241003150000_create_favorites_table.sql` | `20241003150000` `create_favorites_table` | **APPLIED_CONFIRMED** | Ledger exact; `favorites` e `is_favorited` presentes. |
| 29 | `20241007150000_add_case_count_to_profiles.sql` | `20241007150000` `add_case_count_to_profiles` | **PARTIALLY_PRESENT** | Ledger exact; `profiles.case_count` ausente. |
| 30 | `20241007200000_create_ratings_table.sql` | `20241007200000` `create_ratings_table` | **DUPLICATE_OR_DESTRUCTIVE_RISK** | Ledger exact; `ratings`, `get_rating_stats` y `update_lawyer_rating` ausentes; `calculate_lawyer_rating`/`increment_review_count` existen sobre `reviews`; duplicado de 20241007200100. |
| 31 | `20241007200100_create_ratings_table.sql` | `20241007200100` `create_ratings_table` | **DUPLICATE_OR_DESTRUCTIVE_RISK** | Ledger exact; `ratings`, `get_rating_stats` y `update_lawyer_rating` ausentes; `calculate_lawyer_rating`/`increment_review_count` existen sobre `reviews`; duplicado. |
| 32 | `20241125150000_platform_settings_and_payouts.sql` | `20241125150000` `platform_settings_and_payouts` | **APPLIED_CONFIRMED** | Ledger exact; `platform_settings`/`payout_logs` presentes. |
| 33 | `20250101000000_add_lawyer_availability.sql` | `20250101000000` `add_lawyer_availability` | **APPLIED_CONFIRMED** | Ledger exact; `lawyer_availability` presente. |
| 34 | `20260728000000_add_error_logs_observability.sql` | `20260728000000` `add_error_logs_observability` | **APPLIED_CONFIRMED** | Ledger exact; `error_logs` presente. |
| 35 | `20260729000000_prevent_double_booking.sql` | `20260729000000` `prevent_double_booking` | **APPLIED_CONFIRMED** | Ledger exact; funciones/trigger de booking presentes. |
| 36 | `20260803000200_ai_documents_bucket_size_limit.sql` | `20260803000200` `ai_documents_bucket_size_limit` | **APPLIED_CONFIRMED** | Ledger exact; bucket `ai-documents` presente con límite 20 MB. |
| 37 | `20260803000300_create_notifications_table.sql` | `20260803000300` `create_notifications_table` | **APPLIED_CONFIRMED** | Ledger exact; APPLIED_CONFIRMED por ledger + spot checks. |
| 38 | `20260804000000_ai_usage_cost_tracking.sql` | `20260804000000` `ai_usage_cost_tracking` | **APPLIED_CONFIRMED** | Ledger exact; `ai_usage*` e `increment_ai_usage_monthly` presentes. |
| 39 | `20260804010000_ai_trial_hardening.sql` | `20260804010000` `ai_trial_hardening` | **APPLIED_CONFIRMED** | Ledger exact; `ai_subscriptions` y funciones de trial presentes. |
| 40 | `20260805000000_ai_research_requests.sql` | `20260805000000` `ai_research_requests` | **APPLIED_CONFIRMED** | Ledger exact; `ai_research_requests` presente. |
| 41 | `20260807000000_ai_plan_rename_pro_to_essential.sql` | `20260807000000` `ai_plan_rename_pro_to_essential` | **APPLIED_CONFIRMED** | Ledger exact; cambio de plan AI; sin objeto faltante conocido. |
| 42 | `20260808000000_ai_case_timeline_events.sql` | `20260808000000` `ai_case_timeline_events` | **APPLIED_CONFIRMED** | Ledger exact; `ai_case_timeline_events` presente. |
| 43 | `20260809000000_ai_subscriptions_unlimited_trial.sql` | `20260809000000` `ai_subscriptions_unlimited_trial` | **APPLIED_CONFIRMED** | Ledger exact; `ai_subscriptions.unlimited_trial` presente. |
| 44 | `20260812000000_chat_analytics.sql` | `20260812000000` `chat_analytics` | **APPLIED_CONFIRMED** | Ledger exact; `chat_events` presente. |
| 45 | `20260812214712_remote_placeholder.sql` | `20260812214712` `chat_analytics` (nombre distinto) | **PARTIALLY_PRESENT** | Archivo 0 bytes; ledger name `chat_analytics`; `chat_events` presente; nombre duplicado. |
| 46 | `20260824011603_remote_placeholder.sql` | `20260824011603` `add_claims_to_ai_document_analyses` (nombre distinto) | **PARTIALLY_PRESENT** | Archivo 0 bytes; ledger `add_claims_to_ai_document_analyses`; `ai_document_analyses.claims` presente. |
| 47 | `20260827000000_ai_case_workflow_items.sql` | `20260827000000` `ai_case_workflow_items` | **APPLIED_CONFIRMED** | Ledger exact; `ai_case_workflow_items` presente. |
| 48 | `20260904150000_lawyer_saas_foundation.sql` | `20260904150000` `lawyer_saas_foundation` | **APPLIED_CONFIRMED** | Ledger exact; `lawyer_clients` presente. |
| 49 | `20260905000000_bookings_lawyer_direct_rls.sql` | `20260905000000` `bookings_lawyer_direct_rls` | **APPLIED_CONFIRMED** | Ledger exact; APPLIED_CONFIRMED por ledger + spot checks. |
| 50 | `20260906000000_case_booking_relation.sql` | `20260906000000` `case_booking_relation` | **APPLIED_CONFIRMED** | Ledger exact; APPLIED_CONFIRMED por ledger + spot checks. |
| 51 | `20260907000000_rls_gap_closure.sql` | `20260907000000` `rls_gap_closure` | **APPLIED_CONFIRMED** | Ledger exact; APPLIED_CONFIRMED por ledger + spot checks. |
| 52 | `20260907000001_fix_overpermissive_policies.sql` | `20260907000001` `fix_overpermissive_policies` | **APPLIED_CONFIRMED** | Ledger exact; APPLIED_CONFIRMED por ledger + spot checks. |
| 53 | `20260908000000_payments_booking_traceability.sql` | `20260908000000` `payments_booking_traceability` | **APPLIED_CONFIRMED** | Ledger exact; APPLIED_CONFIRMED por ledger + spot checks. |
| 54 | `20260909000000_bookings_meet_link.sql` | `20260909000000` `bookings_meet_link` | **APPLIED_CONFIRMED** | Ledger exact; APPLIED_CONFIRMED por ledger + spot checks. |
| 55 | `20260910000000_pro_entitlement.sql` | `20260910000000` `pro_entitlement` | **APPLIED_CONFIRMED** | Ledger exact; APPLIED_CONFIRMED por ledger + spot checks. |
| 56 | `20260911000000_pro_gates.sql` | `20260911000000` `pro_gates` | **APPLIED_CONFIRMED** | Ledger exact; APPLIED_CONFIRMED por ledger + spot checks. |
| 57 | `20260912000000_pro_ai_limits.sql` | `20260912000000` `pro_ai_limits` | **APPLIED_CONFIRMED** | Ledger exact; APPLIED_CONFIRMED por ledger + spot checks. |
| 58 | `20260913000000_company_authorization_authorities.sql` | `20260913000000` `company_authorization_authorities` | **APPLIED_CONFIRMED** | Ledger exact; APPLIED_CONFIRMED por ledger + spot checks. |
| 59 | `20260913000001_promote_existing_admins_to_app_metadata.sql` | `20260913000001` `promote_existing_admins_to_app_metadata` | **APPLIED_CONFIRMED** | DML-only; ledger exact; 0 perfiles admin, efecto no observable. |
| 60 | `20260914000000_payments_booking_id_unique.sql` | `20260914000000` `payments_booking_id_unique` | **APPLIED_CONFIRMED** | Ledger exact; índice único `uniq_payments_booking_id` presente. |
| 61 | `20260915000000_authorization_lockdown.sql` | `20260915000000` `authorization_lockdown` | **APPLIED_CONFIRMED** | Ledger exact; policies de `payments` presentes. |
| 62 | `20260915000002_booking_pricing_snapshot.sql` | `20260915000002` `booking_pricing_snapshot` | **APPLIED_CONFIRMED** | Ledger exact; APPLIED_CONFIRMED por ledger + spot checks. |
| 63 | `20260915000003_subscription_events.sql` | `20260915000003` `subscription_events` | **DUPLICATE_OR_DESTRUCTIVE_RISK** | Ledger exact; `DROP TABLE IF EXISTS` en replay; tabla presente. |
| 64 | `20260915000004_booking_availability_and_expiration.sql` | `20260915000004` `booking_availability_and_expiration` | **APPLIED_CONFIRMED** | Ledger exact; APPLIED_CONFIRMED por ledger + spot checks. |
| 65 | `20260915000005_notification_deliveries.sql` | `20260915000005` `notification_deliveries` | **APPLIED_CONFIRMED** | Ledger exact; APPLIED_CONFIRMED por ledger + spot checks. |
| 66 | `20260916000000_pro_gate_lawyer_services.sql` | `20260916000000` `pro_gate_lawyer_services` | **APPLIED_CONFIRMED** | Ledger exact; APPLIED_CONFIRMED por ledger + spot checks. |
| 67 | `20260917000000_pro_first_case_free.sql` | `20260917000000` `pro_first_case_free` | **APPLIED_CONFIRMED** | Ledger exact; APPLIED_CONFIRMED por ledger + spot checks. |
| 68 | `20260918000000_pro_subscription_payments.sql` | `20260918000000` `pro_subscription_payments` | **APPLIED_CONFIRMED** | Ledger exact; APPLIED_CONFIRMED por ledger + spot checks. |
| 69 | `20260919000000_profiles_is_founder.sql` | `20260919000000` `profiles_is_founder` | **APPLIED_CONFIRMED** | Ledger exact; APPLIED_CONFIRMED por ledger + spot checks. |
| 70 | `20260920000000_pro_founder_claim.sql` | `20260920000000` `pro_founder_claim` | **APPLIED_CONFIRMED** | Ledger exact; APPLIED_CONFIRMED por ledger + spot checks. |
| 71 | `20260921000000_pro_founder_reservations.sql` | `20260921000000` `pro_founder_reservations` | **APPLIED_CONFIRMED** | Ledger exact; APPLIED_CONFIRMED por ledger + spot checks. |
| 72 | `20260922000000_ai_workspaces_canonical_creation.sql` | `20260922000000` `ai_workspaces_canonical_creation` | **APPLIED_CONFIRMED** | Ledger exact; APPLIED_CONFIRMED por ledger + spot checks. |
| 73 | `20260923000000_ai_core_authorities.sql` | `20260923000000` `<vacío>` (nombre distinto) | **OBJECT_PRESENT_LEDGER_UNKNOWN** | Versión exacta pero ledger name vacío; defaults, policy y funciones AI presentes. |
| 74 | `20260924000000_pro_free_case_lifetime.sql` | `20260924000000` `pro_free_case_lifetime` | **APPLIED_CONFIRMED** | Ledger exact; APPLIED_CONFIRMED por ledger + spot checks. |
| 75 | `20260925000000_pro_active_case_capacity.sql` | `20260925000000` `pro_active_case_capacity` | **APPLIED_CONFIRMED** | Ledger exact; APPLIED_CONFIRMED por ledger + spot checks. |
| 76 | `20260926000000_safe_case_deletion.sql` | `20260926000000` `safe_case_deletion` | **APPLIED_CONFIRMED** | Ledger exact; APPLIED_CONFIRMED por ledger + spot checks. |
| 77 | `20260927000000_services_no_pro.sql` | `20260927000000` `services_no_pro` | **APPLIED_CONFIRMED** | Ledger exact; APPLIED_CONFIRMED por ledger + spot checks. |
| 78 | `20260928000000_ai_operation_metering.sql` | `20260928000000` `ai_operation_metering` | **APPLIED_CONFIRMED** | Ledger exact; APPLIED_CONFIRMED por ledger + spot checks. |
| 79 | `20260929000000_ai_usage_unknown_estimated_cost.sql` | `20260929000000` `ai_usage_unknown_estimated_cost` | **APPLIED_CONFIRMED** | Ledger exact; APPLIED_CONFIRMED por ledger + spot checks. |
| 80 | `20260930000000_pro_ai_allowance.sql` | `20260930000000` `pro_ai_allowance` | **APPLIED_CONFIRMED** | Ledger exact; APPLIED_CONFIRMED por ledger + spot checks. |
| 81 | `20260930000100_pro_free_case_allowance.sql` | `20260930000100` `pro_free_case_allowance` | **APPLIED_CONFIRMED** | Ledger exact; APPLIED_CONFIRMED por ledger + spot checks. |
| 82 | `20261001000000_free_case_research_allowance.sql` | `20261001000000` `free_case_research_allowance` | **APPLIED_CONFIRMED** | Ledger exact; APPLIED_CONFIRMED por ledger + spot checks. |
| 83 | `20261002000000_auth_has_password.sql` | `20261002000000` `auth_has_password` | **APPLIED_CONFIRMED** | Ledger exact; `has_auth_password` ausente porque 20261003000000 la elimina. |
| 84 | `20261003000000_drop_invalid_auth_has_password.sql` | `20261003000000` `drop_invalid_auth_has_password` | **APPLIED_CONFIRMED** | Ledger exact; APPLIED_CONFIRMED por ledger + spot checks. |
| 85 | `20261004000000_pro_plus_plan_values.sql` | `20261004000000` `pro_plus_plan_values` | **APPLIED_CONFIRMED** | Ledger exact; APPLIED_CONFIRMED por ledger + spot checks. |
| 86 | `20261004022925_case_operational_history_timeline.sql` | `20261004022925` `case_operational_history_timeline` | **APPLIED_CONFIRMED** | Ledger exact; APPLIED_CONFIRMED por ledger + spot checks. |
| 87 | `20261005000000_plus_v1_capacity_and_transitions.sql` | `20261005000000` `plus_v1_capacity_and_transitions` | **APPLIED_CONFIRMED** | Ledger exact; APPLIED_CONFIRMED por ledger + spot checks. |
| 88 | `20261006000000_paid_dominates_legacy_docs.sql` | `20261006000000` `paid_dominates_legacy_docs` | **APPLIED_CONFIRMED** | Ledger exact; APPLIED_CONFIRMED por ledger + spot checks. |
| 89 | `20261007000000_case_control_next_action.sql` | `20261007000000` `case_control_next_action` | **APPLIED_CONFIRMED** | Ledger exact; APPLIED_CONFIRMED por ledger + spot checks. |
| 90 | `20261008000000_case_stage.sql` | `20261008000000` `case_stage` | **APPLIED_CONFIRMED** | Ledger exact; APPLIED_CONFIRMED por ledger + spot checks. |
| 91 | `20261009000000_client_follow_up.sql` | `20261009000000` `client_follow_up` | **APPLIED_CONFIRMED** | Ledger exact; APPLIED_CONFIRMED por ledger + spot checks. |
| 92 | `20261010000000_ai_case_intelligence_snapshots.sql` | `20261010000000` `ai_case_intelligence_snapshots` | **APPLIED_CONFIRMED** | Ledger exact; APPLIED_CONFIRMED por ledger + spot checks. |
| 93 | `20261011000000_ai_case_drafts.sql` | `20261011000000` `ai_case_drafts` | **APPLIED_CONFIRMED** | Ledger exact; APPLIED_CONFIRMED por ledger + spot checks. |
| 94 | `20261013000000_blog_post_views_reader.sql` | `20261013000000` `harden_google_integrations_token_access` (nombre distinto) | **OBJECT_PRESENT_LEDGER_UNKNOWN** | Ledger name `harden_google_integrations_token_access`; `get_blog_post_views` presente; nombre local distinto. |
| 95 | `20261014000000_case_rag_chunks.sql` | `20261014000000` `case_rag_chunks` | **APPLIED_CONFIRMED** | Ledger exact; APPLIED_CONFIRMED por ledger + spot checks. |
| 96 | `20261015000000_case_rag_retrieval.sql` | `20261015000000` `case_rag_retrieval` | **APPLIED_CONFIRMED** | Ledger exact; APPLIED_CONFIRMED por ledger + spot checks. |
| 97 | `20261016000000_legal_consent.sql` | `20261016000000` `legal_consent` | **APPLIED_CONFIRMED** | Ledger exact; columnas de consentimiento presentes. |
| 98 | `20261017000000_drop_legacy_busy_slots_overload.sql` | `20261017000000` `drop_legacy_busy_slots_overload` | **APPLIED_CONFIRMED** | Ledger exact; APPLIED_CONFIRMED por ledger + spot checks. |
| 99 | `20261017212650_ai_case_draft_versions.sql` | `20261017212650` `ai_case_draft_versions` | **DUPLICATE_OR_DESTRUCTIVE_RISK** | Ledger exact; SHA idéntico a 20261020000000; tabla presente. |
| 100 | `20261018000000_pro_free_client_grant.sql` | `20261018000000` `pro_free_client_grant` | **APPLIED_CONFIRMED** | Ledger exact; APPLIED_CONFIRMED por ledger + spot checks. |
| 101 | `20261019000000_harden_google_integrations_token_access.sql` | `20261019000000` `harden_google_integrations_token_access` | **APPLIED_CONFIRMED** | Ledger exact; la migración elimina la policy SELECT sin reemplazo (default-deny); INSERT/UPDATE/DELETE presentes. |
| 102 | `20261020000000_ai_case_draft_versions.sql` | `20261020000000` `ai_case_draft_versions` | **DUPLICATE_OR_DESTRUCTIVE_RISK** | Ledger exact; SHA idéntico a 20261017212650; tabla presente. |
| 103 | `20261023000000_fix_reserve_pro_founder_slot_profiles_column.sql` | `20261023000000` `fix_reserve_pro_founder_slot_profiles_column` | **APPLIED_CONFIRMED** | Ledger exact; APPLIED_CONFIRMED por ledger + spot checks. |
| 104 | `20261024000000_subscription_events_atomic_claim.sql` | `20261024000000` `subscription_events_atomic_claim` | **APPLIED_CONFIRMED** | Ledger exact; APPLIED_CONFIRMED por ledger + spot checks. |
| 105 | `20261026000000_pro_unresolved_provider_events.sql` | `20261026000000` `pro_unresolved_provider_events` | **APPLIED_CONFIRMED** | Ledger exact; APPLIED_CONFIRMED por ledger + spot checks. |
| 106 | `20261026000100_ai_unresolved_provider_events.sql` | `20261026000100` `ai_unresolved_provider_events` | **APPLIED_CONFIRMED** | Ledger exact; APPLIED_CONFIRMED por ledger + spot checks. |
| 107 | `20261026000200_subscription_events_hardening.sql` | `20261026000200` `subscription_events_hardening` | **APPLIED_CONFIRMED** | Ledger exact; APPLIED_CONFIRMED por ledger + spot checks. |
| 108 | `20261026000300_unresolved_inbox_review_state.sql` | `20261026000300` `unresolved_inbox_review_state` | **APPLIED_CONFIRMED** | Ledger exact; APPLIED_CONFIRMED por ledger + spot checks. |
| 109 | `20261027000000_unresolved_payment_reversal_events.sql` | `20261027000000` `unresolved_payment_reversal_events` | **APPLIED_CONFIRMED** | Ledger exact; APPLIED_CONFIRMED por ledger + spot checks. |
| 110 | `20261031000000_ai_case_draft_document_settings.sql` | `20261031000000` `ai_case_draft_document_settings` | **APPLIED_CONFIRMED** | Ledger exact; `ai_case_drafts.document_settings` presente. |
| 111 | `20261101000000_ai_case_draft_comments.sql` | `20261101000000` `ai_case_draft_comments` | **APPLIED_CONFIRMED** | Ledger exact; APPLIED_CONFIRMED por ledger + spot checks. |
| 112 | `20261105004400_prospecting_automation.sql` | `20261105004400` `prospecting_automation` | **APPLIED_CONFIRMED** | Ledger exact; APPLIED_CONFIRMED por ledger + spot checks. |
| 113 | `20261105225853_prospecting_quality_limits.sql` | `20261105225853` `prospecting_quality_limits` | **APPLIED_CONFIRMED** | Ledger exact; APPLIED_CONFIRMED por ledger + spot checks. |
| 114 | `20261106120000_prospecting_quality_version.sql` | `20261106120000` `prospecting_quality_version` | **APPLIED_CONFIRMED** | Ledger exact; APPLIED_CONFIRMED por ledger + spot checks. |
| 115 | `20261108231852_service_inquiries.sql` | `20261108231852` `service_inquiries` | **APPLIED_CONFIRMED** | Ledger exact; APPLIED_CONFIRMED por ledger + spot checks. |
| 116 | `20261113000000_services_b1_1_orders_rls_storage.sql` | — | **PENDING_VERIFIED** | Commit `1a97a45` fusionado en `main`, pero sin fila en `schema_migrations`; 10 tablas `service_order_*` y bucket `service-payment-proofs` ausentes. |
| 117 | `20261116000000_prospecting_block3_ledger_guard.sql` | `20261116000000` `prospecting_block3_ledger_guard` | **APPLIED_CONFIRMED** | Ledger exact; APPLIED_CONFIRMED por ledger + spot checks. |
| 118 | `20261116000100_prospecting_block3_ledger_backfill.sql` | `20261116000100` `prospecting_block3_ledger_backfill` | **APPLIED_CONFIRMED** | Ledger exact; APPLIED_CONFIRMED por ledger + spot checks. |
| 119 | `20261116000200_prospecting_block3_permissions.sql` | `20261116000200` `prospecting_block3_permissions` | **APPLIED_CONFIRMED** | Ledger exact; APPLIED_CONFIRMED por ledger + spot checks. |
| 120 | `20261124183450_phase2e_rpc_privilege_hardening.sql` | `20261124183450` `phase2e_rpc_privilege_hardening` | **APPLIED_CONFIRMED** | Ledger exact; hardening de privilegios RPC. |
| 121 | `20261125100000_phase2f_payment_events_privilege_hotfix.sql` | — | **PENDING_VERIFIED** | Sin ledger; anon/authenticated conservan SELECT/INSERT/UPDATE/DELETE/TRUNCATE en `payment_events`; `payments` TRUNCATE sigue concedido. |
| 122 | `20261125120000_phase2f_payout_eligibility.sql` | — | **PENDING_VERIFIED** | Sin ledger; columnas `confirmed_at`, `confirmation_source`, `payout_eligible` y constraints/funciones/triggers ausentes. |
| 123 | `20261127120000_phase2f_integrity_compatibility.sql` | — | **PARTIALLY_PRESENT** | Sin ledger; índice `payment_events_success_payment_once` presente; `zz_reconcile...`/`record_webhook...` ausentes; parcial/manual. |
| 124 | `20261128120000_phase2f_integrity_enforcement.sql` | — | **PENDING_VERIFIED** | Sin ledger; constraints, funciones/triggers de enforcement e índice webhook ausentes. |

---

## 7. Orden recomendado para una futura remediación

Este orden es una propuesta documental. **No se ejecutó nada en producción.**

1. **Restaurar evidencia reproducible.** Recuperar una credencial read-only del auditor y repetir ledger/catálogo con esa fuente. No usar MCP administrativo como sustituto del ledger.
2. **Congelar cambios y respaldar.** Antes de cualquier migración Phase 2F: backup/verificación de `payments` y `payment_events`; registrar conteos, divisas, gateways y duplicados.
3. **Phase 2F-0 hotfix.** Aplicar `20261125100000`; verificar que clientes pierdan escritura/truncado y que `service_role` conserve lo necesario para webhook.
4. **Phase 2F-1 elegibilidad.** Aplicar `20261125120000`; revisar backfill y dejar históricos en `payout_eligible=false`; validar constraint y triggers. Decidir el tratamiento del pago `usd` y de la ausencia de `payment_gateway_id`; no corregir datos sin aprobación.
5. **Phase 2F-2a compatibilidad.** Reconciliar el índice huérfano `payment_events_success_payment_once`; verificar duplicados `success`; decidir el evento no canónico; aplicar `20261127120000` de forma idempotente o adoptar el objeto con migración forward.
6. **Phase 2F-2b enforcement.** Desplegar primero el backend que invoca `public.record_webhook_payment_event()`; después aplicar `20261128120000` con datos canónicos validados; verificar constraints/triggers/índice y revocaciones a `service_role`.
7. **B1.1.** Revisar la migración del commit `1a97a45` y su test; crear bucket `service-payment-proofs`; aplicar las 10 tablas `service_order_*`, policies, guards y `service_orders_status_gate`; verificar RLS y storage.
8. **Drift legacy.** No re-ejecutar ratings, bootstraps vacíos, placeholders ni `20260915000003`. Crear migraciones forward explícitas para decidir si `ratings` debe existir o si `reviews` es la tabla canónica; reconciliar `ratingService` con `reviews`/`calculate_lawyer_rating`.
9. **Ledger.** No editar `schema_migrations` manualmente. Cualquier reparación debe ser una migración/procedimiento aprobado y auditado.
10. **Re-auditoría.** Repetir esta reconciliación con el auditor restaurado; verificar RLS, grants, defaults y que no haya escritura cliente.

---

## 8. Bloqueos explícitos

- `/tmp/uplegal-auditor-password` ausente; `$HOME/.pgpass` y `$HOME/.pg_service.conf` ausentes; variables `PG*`/`SUPABASE_DB_PASSWORD`/`SUPABASE_ACCESS_TOKEN` unset; `psql`/`pg_isready`/`op` no instalados; keychain sin los servicios exactos `legalup_migration_auditor`, `upLegal`, `upLegal-Production` ni `supabase`.
- `SET LOCAL ROLE legalup_migration_auditor` falla con `42501`.
- Ledger histórico de 119 filas leído mediante MCP administrativo, no mediante el rol auditor; no reproducible.
- 8 archivos vacíos sin versión no vacía en Git ni en los otros 4 worktrees; 319 commits y 230 blobs inalcanzables revisados; DDL exacto no reconstruible.
- `payments.currency` default `'usd'` vs `'CLP'` local; `payment_gateway_id` presente sin migración local identificada.
- Los 5 eventos `success` no matchean ninguno de los 5 pagos por gateway, id ni metadata; no hay relación canónica evento-pago.
- `reviews` existe sin migración local que la cree, sin unique `(lawyer_id, client_id)` y con policy SELECT `USING (true)` que anula el filtro de aprobación.
- B1.1 está fusionado en `main` pero su migración no está en `schema_migrations`; Phase 2F no está aplicado.
- No se verificaron exhaustivamente todos los objetos de las 98 migraciones `APPLIED_CONFIRMED`; se usó ledger exacto y spot checks.
- No se modificaron permisos para sortear los bloqueos.

---

## 9. Estado por bloqueo

| # | Bloqueo | Estado | Evidencia | Fuente | Riesgo | Qué falta |
|---:|---|---|---|---|---|---|
| 1 | Credencial/login del auditor | **ABIERTO** | Sin `/tmp/uplegal-auditor-password`, `.pgpass`, `.pg_service.conf`, variables `PG*` ni cliente SQL; `SET LOCAL ROLE` falla `42501` | Shell, keychain, env, MCP | Ledger y catálogo no reproducibles con el rol auditor | Credencial read-only vigente y cliente `psql`/equivalente; repetir ledger y catálogo |
| 2 | Cuerpo remoto de las 8 migraciones vacías | **NO_RECUPERABLE_LOCAL** | 0 bytes en 5 worktrees; 319 commits y 230 blobs inalcanzables sin versión no vacía; solo ledger acredita nombre/versión | Git, worktrees, ledger | DDL/bootstrap inicial no reconstruible; no se puede verificar su efecto exacto | Backup remoto, artifact de despliegue o confirmación formal de que el cuerpo remoto es vacío |
| 3 | Phase 2F hotfix/elegibilidad/enforcement | **NO_APLICADO** | Sin filas de ledger; faltan columnas, constraints, funciones `zz_*`, triggers e índice webhook; `service_role` conserva escritura | Ledger, catálogo, grants | Brecha de escritura cliente y payout sin elegibilidad canónica | Resolver orden de despliegue, backup, backend RPC y aprobación; aplicar migraciones forward |
| 4 | Phase 2F compatibilidad parcial | **PARCIAL/MANUAL** | `payment_events_success_payment_once` existe; `zz_reconcile_payment_confirmation` y `record_webhook_payment_event` ausentes; 5 eventos success sin pago asociado | Catálogo, datos read-only | Re-ejecutar puede chocar con el índice huérfano; no hay evidencia de reconciliación | Decidir evento no canónico, validar duplicados y adoptar/reconciliar el índice con migración forward |
| 5 | Relación evento-pago Phase 2F | **SIN_EVIDENCIA** | 0 matches por gateway, id y metadata; el evento de 77,000 y el pago `usd` de 77,000 coinciden en monto/fecha, pero no hay clave de identidad | Datos read-only | No se puede declarar pagos confirmados ni backfill de elegibilidad | Prueba de identidad desde la pasarela, ledger de webhooks o reconciliación manual aprobada |
| 6 | B1.1 | **CÓDIGO_FUSIONADO / DB_NO_APLICADA** | Commit `1a97a45` ancestro de HEAD y en `main`; `20261113000000` ausente de `schema_migrations`; 10 tablas y bucket ausentes | Git, ledger, catálogo | Código espera objetos que no existen; despliegue fallaría o quedaría inerte | Revisión RLS/storage, creación de bucket y aplicación ordenada de la migración |
| 7 | Ratings/reviews | **DRIFT_NO_REPRODUCIBLE** | `ratings` ausente; `reviews` existe sin migración local que la cree; sin unique; policy SELECT `USING (true)`; fix histórico eliminado en `c5ce1f5` | Catálogo, políticas, Git | Código usa dos contratos; reviews aprobadas no quedan aisladas por RLS | Decisión canónica `ratings` vs `reviews`; migración forward de esquema, constraints y policies |
| 8 | Default `payments.currency` | **DRIFT** | Producción `'usd'`; local `'CLP'`; 1 pago `usd` / 4 `CLP`; ninguna migración posterior lo explica | Catálogo, datos, migración | Guard Phase 2F no elegible para el pago `usd`; backfill no autorizado | Decidir moneda canónica y migración forward aprobada; no corregir datos sin autorización |
| 9 | Ledger reproducible | **HISTÓRICO** | 119 filas leídas con MCP administrativo; 8 filas vacías y 2 ratings aplicadas pero sin objetos; B1.1/Phase 2F sin filas | Ledger, catálogo | No se puede atribuir el ledger al rol auditor ni probar replay | Repetir con auditor; documentar discrepancias y reparar solo con migraciones auditadas |

---

## 10. Cierre y plan mínimo de producción

La auditoría se cierra con la evidencia de las secciones anteriores. Este plan no reabre búsquedas, no reconstruye migraciones vacías y no ejecuta SQL. Las 124 migraciones quedan agrupadas en tres categorías, con las 98 `APPLIED_CONFIRMED` y los casos especiales ya documentados.

### 10.1 Agrupación de los 124 registros

| Categoría | Total | Composición | Tratamiento |
|---|---:|---|---|
| **Aplicadas y verificadas** | **101** | 98 `APPLIED_CONFIRMED` + 3 duplicadas ya aplicadas: `20260915000003_subscription_events`, `20261017212650_ai_case_draft_versions`, `20261020000000_ai_case_draft_versions` | No se ejecutan. Las 3 duplicadas quedan marcadas `NO_REPLAY` por riesgo destructivo o idempotente; no afectan la operación. |
| **Pendientes con SQL íntegro y dependencias conocidas** | **9** | Las 9 filas de §10.2 | Se ejecutan solo en la secuencia indicada y con preflight/backup. |
| **Bloqueadas** | **14** | 8 archivos vacíos + `20240927020000_create_payments_tables` (drift) + `20241007200000`/`20241007200100` (ratings) + `20260923000000`/`20261013000000` (ledger ambiguo) + `20240929170500_fix_university_column` (dependencia no resuelta) | No se ejecutan ni se reconstruyen. Requieren decisión explícita. |

Control: **101 + 9 + 14 = 124**.

### 10.2 Migraciones pendientes y secuencia

| # | Migración | Estado | Dependencias | Ventana |
|---:|---|---|---|---|
| 1 | `20261125100000_phase2f_payment_events_privilege_hotfix.sql` | SQL íntegro; sin ledger | `payment_events`, `payments`, policy admin `Enable select for admins v2`; no depende de otra migración Phase 2F | **Etapa 1**, ejecutable ya tras preflight |
| 2 | `20261125120000_phase2f_payout_eligibility.sql` | SQL íntegro; sin ledger | Hotfix Phase 2F; `payments`, `payment_events`, `security_platform_admin()`; decisión sobre `usd`/gateway | **Etapa 2**, después del hotfix; sin backfill |
| 3 | `20261127120000_phase2f_integrity_compatibility.sql` | SQL íntegro; parcial/manual | Índice huérfano `payment_events_success_payment_once`; decisión sobre evento no canónico; tipos ya compatibles | **Etapa 3**, solo tras reconciliar el índice |
| 4 | `20261128120000_phase2f_integrity_enforcement.sql` | SQL íntegro; sin ledger | Etapas 1–3; backend invocando `record_webhook_payment_event()`; datos canónicos | **Etapa 4**, última de Phase 2F |
| 5 | `20261113000000_services_b1_1_orders_rls_storage.sql` | SQL íntegro; sin ledger | `companies`, `service_inquiries`, `profiles`, `auth.users`; bucket `service-payment-proofs`; revisión RLS/storage | **Etapa 5**, independiente de Phase 2F |
| 6 | `20240927030000_add_lawyer_earnings_function.sql` | SQL íntegro; objeto ausente | `payments`, `profiles`; no bloquea Phase 2F | Independiente, posterior o separada |
| 7 | `20240927040000_add_balance_to_profiles.sql` | SQL íntegro; columna/función ausentes | `profiles`; no bloquea Phase 2F | Independiente, posterior o separada |
| 8 | `20240930140000_add_get_columns_info_function.sql` | SQL íntegro; función ausente | Catálogo `information_schema`; no bloquea Phase 2F | Independiente, posterior o separada |
| 9 | `20241007150000_add_case_count_to_profiles.sql` | SQL íntegro; columna ausente | `profiles`; no bloquea Phase 2F | Independiente, posterior o separada |

Las migraciones 6–9 no son necesarias para la primera etapa ni para Phase 2F. No deben mezclarse con la ventana de pagos.

### 10.3 Phase 2F: impedimento y cambio mínimo

| Migración | Qué impide aplicarla | Cambio mínimo | ¿Puede ejecutarse? |
|---|---|---|---|
| `20261125100000` hotfix | No hay impedimento SQL; solo falta una ventana controlada y no está en ledger | Ninguno sobre el SQL; backup de grants, aplicación transaccional y verificación de que `service_role` conserva escritura | **Sí, Etapa 1** |
| `20261125120000` elegibilidad | Depende del hotfix; ningún histórico cumple elegibilidad completa; 1 pago `usd`, 0 con `payment_gateway_id`; la migración no hace backfill | No cambiar el guard ni hacer backfill; aplicar después del hotfix, dejar `payout_eligible=false` y decidir moneda/gateway antes de habilitar payouts | **Sí, Etapa 2**, sin payouts |
| `20261127120000` compatibilidad | El índice `payment_events_success_payment_once` existe sin ledger; re-ejecutar puede chocar; el evento no canónico no está reconciliado | Migración forward mínima que adopte o elimine el índice con autorización, sin recrearlo; decidir el tratamiento del evento no canónico | **Después de corregir el índice** |
| `20261128120000` enforcement | Depende de compatibilidad y de un backend que use el RPC; `service_role` aún conserva escritura; datos históricos no canónicos | Desplegar primero el backend con `record_webhook_payment_event()`, resolver índice/evento y aplicar al final; no cambiar el contrato de datos en la migración | **Etapa 4**, última |

No se propone SQL nuevo, backfill ni cambio de contrato para Phase 2F. La decisión sobre el pago `usd`, la ausencia de `payment_gateway_id` y el evento no canónico queda fuera de la migración.

### 10.4 Bloqueadas: decisión requerida

| Bloqueo | Migraciones afectadas | Decisión necesaria |
|---|---|---|
| SQL ausente | `20240925184330`, `20240925184900`, `20240925185100`, `20240925185300`, `20240925185500`, `20240925192000`, `20260812214712`, `20260824011603` | Aceptar el ledger como evidencia o recuperar un backup remoto. **No reconstruir SQL.** |
| Drift de pagos | `20240927020000_create_payments_tables` | Decidir moneda canónica (`usd` vs `CLP`) y tratamiento del pago `usd`; no corregir datos sin aprobación. |
| Drift de ratings | `20241007200000`, `20241007200100` | Decidir si `ratings` debe existir; **no se incluye `reviews` en este plan** porque no es dependencia directa de pagos. |
| Ledger ambiguo | `20260923000000`, `20261013000000` | Verificar o aceptar la asociación; no re-ejecutar. |
| Dependencia no resuelta | `20240929170500_fix_university_column` | Confirmar helpers `column_exists`/`get_profile_columns` o dejar la migración sin replay; no ejecutar a ciegas. |

También quedan fuera de cualquier replay: `20260915000003_subscription_events` y las dos versiones de `ai_case_draft_versions`, por riesgo destructivo o duplicado.

### 10.5 Plan mínimo por etapas

**Etapa 0 — Preflight obligatorio (no es una migración).** Backup/verificación de `payments` y `payment_events`; snapshot de grants; confirmar policy admin; confirmar que no hay cambios locales sin revisar. Si no hay backup o ventana de rollback, no se avanza.

**Etapa 1 — Hotfix Phase 2F (mecanismo selectivo).** El `GO` de §10.6 queda condicionado a este procedimiento. No usar `supabase db push`, `supabase migration up` ni `migration repair` para ejecutar el SQL: solo `psql -f` aplica el archivo seleccionado; `migration repair` se usa únicamente después de verificar y solo para el historial.

**Validación técnica.** CLI instalada: `supabase 2.108.0`; `supabase migration repair --help` confirma `--status applied`, `--linked`, `--db-url` y `--password`. El archivo `supabase/.temp/cli-latest` contiene `v3.5.0`, pero no es el binario en ejecución. La tabla que usa la CLI es `supabase_migrations.schema_migrations` (`version text NOT NULL PRIMARY KEY`; columnas opcionales `name text` y `statements text[]` según la implementación 2.108.0); `migration repair` actualiza el historial, no ejecuta el SQL. El archivo tiene 77 líneas, 2,799 bytes y SHA-256 `4e70ad8af53228fdde3c3611f52a79e2294627798ace646737423e19bbe66af5`; contiene `BEGIN`/`COMMIT`, por lo que se ejecuta con `psql -f` sin añadir `--single-transaction`.

1. **Preflight y backup fresco.** Tomar un backup verificado de `payments` y `payment_events`; snapshot de grants, policies, RLS y conteos de filas. Verificar que el backup sea restaurable. Si no hay backup o ventana de rollback, no avanzar.

2. **Confirmar proyecto y archivo.** Confirmar el proyecto vinculado `lgxsfmvyjctxehwslvyw` y que el SHA-256 del archivo coincida exactamente. Verificar que `20261125100000` no exista aún en el ledger.

3. **Aplicar solo el archivo.** Usar la conexión de producción autorizada mediante un secreto inyectado; no guardar la URL en el repositorio:

   ```bash
   psql "$PRODUCTION_DB_URL" -v ON_ERROR_STOP=1 \
     -f supabase/migrations/20261125100000_phase2f_payment_events_privilege_hotfix.sql
   ```

   No usar `psql -1`/`--single-transaction`: el archivo ya contiene `BEGIN`/`COMMIT`. No usar `db push` ni ejecutar otras migraciones. El comando debe terminar con código 0. Este host no tiene `psql`; la ejecución debe hacerse desde un host autorizado con cliente PostgreSQL 17. No se ejecutó nada en esta revisión.

4. **Verificar permisos y policy antes del ledger.** Confirmar que no haya cambios de datos y que los privilegios efectivos sean los esperados:

   ```sql
   SELECT
     has_table_privilege('anon', 'public.payment_events', 'SELECT') AS anon_select,
     has_table_privilege('anon', 'public.payment_events', 'INSERT') AS anon_insert,
     has_table_privilege('authenticated', 'public.payment_events', 'SELECT') AS auth_select,
     has_table_privilege('authenticated', 'public.payment_events', 'INSERT') AS auth_insert,
     has_table_privilege('authenticated', 'public.payment_events', 'UPDATE') AS auth_update,
     has_table_privilege('authenticated', 'public.payment_events', 'DELETE') AS auth_delete,
     has_table_privilege('authenticated', 'public.payment_events', 'TRUNCATE') AS auth_truncate,
     has_table_privilege('authenticated', 'public.payments', 'TRUNCATE') AS auth_payments_truncate,
     has_table_privilege('service_role', 'public.payment_events', 'INSERT') AS service_insert;
   ```

   Esperado: `anon_*` y `auth_insert`/`auth_update`/`auth_delete`/`auth_truncate`/`auth_payments_truncate` en `false`; `auth_select` y `service_insert` en `true`. Confirmar además que `service_role` conserva escritura y que la policy admin `Enable select for admins v2` sigue presente con `profiles.user_id`, `auth.uid()` y `admin`. Si algo no coincide, no ejecutar `migration repair`.

5. **Registrar la versión solo después de verificar.** Con el SQL aplicado y verificado:

   ```bash
   supabase migration repair --status applied 20261125100000 --linked
   ```

   El CLI 2.108.0 puede solicitar la contraseña de la base; suministrarla desde el gestor autorizado. Este comando solo actualiza `supabase_migrations.schema_migrations`; no vuelve a ejecutar el SQL y no debe usarse para aplicar migraciones.

6. **Verificar ledger y ausencia de otras aplicaciones.** Consultar la fila y comparar el total contra el snapshot del preflight:

   ```sql
   SELECT version, name
   FROM supabase_migrations.schema_migrations
   WHERE version = '20261125100000';
   ```

   Debe existir exactamente una fila nueva, con esa versión, y el total debe ser el del snapshot + 1; ninguna otra versión debe haber cambiado. Si aparece otra migración o la fila es incorrecta, detenerse.

**Criterios de aborto.** Abortar sin ejecutar `migration repair` si falta el backup, el SHA-256 no coincide, el proyecto es distinto, `psql` devuelve código distinto de 0, la transacción no confirma, los privilegios/policy no coinciden, o el ledger ya contenía la versión antes de aplicar. Si el error ocurre antes del `COMMIT`, la transacción debe quedar revertida al cerrar la conexión; verificar que no haya cambios. Si el error ocurre después del `COMMIT`, no repetir el SQL: restaurar grants/comment desde el snapshot aprobado y detenerse. No editar el ledger a mano.

**Recuperación.** Si el SQL se aplicó y verificó pero `migration repair` falló, no reaplicar el SQL; corregir el historial con el CLI oficial tras diagnosticar, o detenerse si no se puede garantizar la correspondencia. Si el ledger tiene la fila pero el SQL no está aplicado, detenerse y corregir el historial con el procedimiento aprobado. Nunca borrar ni insertar filas del ledger manualmente.

**Etapa 2 — Elegibilidad.** Aplicar `20261125120000` después de Etapa 1. No hacer backfill; confirmar `payout_eligible=false` en los 5 históricos. No habilitar payouts. Decidir antes de la Etapa 3 si el pago `usd` y la ausencia de gateway se excluyen, se reconcilian o se dejan fuera del alcance.

**Etapa 3 — Compatibilidad.** Antes de aplicar `20261127120000`, resolver el índice huérfano y el evento no canónico. Usar una migración forward mínima para adoptar el índice existente o eliminarlo con autorización; no recrearlo. Verificar funciones, índice webhook y ausencia de duplicados `success`.

**Etapa 4 — Enforcement.** Desplegar primero el backend que usa `record_webhook_payment_event()`. Aplicar `20261128120000` solo después de Etapa 3 y con datos validados. Verificar constraints, triggers, índice webhook y revocaciones de `service_role`.

**Etapa 5 — B1.1, carril separado.** Revisar RLS/storage y crear el bucket `service-payment-proofs`; aplicar `20261113000000` y su test en una ventana independiente. No depende de Phase 2F, pero no debe mezclarse sin rollback propio.

**Etapa 6 — Legacy opcional.** Las migraciones 6–9 de §10.2 pueden ejecutarse de forma independiente si el producto las necesita. No son requisito para la primera etapa ni para Phase 2F.

### 10.6 Recomendación

**`GO` para la Etapa 1**, limitada exclusivamente a `20261125100000_phase2f_payment_events_privilege_hotfix.sql`, una vez completado el preflight/backup de la Etapa 0.

**`NO-GO` para las Etapas 2–5** hasta resolver, en este orden: decisión sobre el pago `usd`/gateway, reconciliación del índice huérfano, tratamiento del evento no canónico y despliegue del backend RPC. Las migraciones bloqueadas y los replays destructivos quedan fuera del plan.
