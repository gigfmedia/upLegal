# LegalUp – Informe de Inspección e Implementación 1

## Estado Actual

- **Worktree:** `phase1_worktree`
- **Branch:** `security/profiles-phase-1`
- **SHA base:** `d0025f214c6b09e56457d5a60bfb9d040e659168`
- **Veredicto:** `HARNESS READY FOR MANUAL GITHUB ACTIONS EXECUTION`

## Cambios Realizados

### Archivos de Producto (conservados en worktree)

1. `supabase/migrations/20261211120000_add_public_listing_consent_and_profiles_public.sql`
   - Migración UP con ACLs de columna corregidas
   - `security_invoker = true` en vista `profiles_public`
   - Políticas RLS con `DROP POLICY IF EXISTS`
   - Trigger en `profiles` para `public_listing_consent`

2. `supabase/migrations/20261211120000_rollback_public_security.sql`
   - Script DOWN documentado
   - Revoca grants y elimina objetos

### Archivo Local Excluido de la Entrega

- `supabase/migrations/20240926230000_add_user_id_to_profiles.sql`
  - Parche de compatibilidad para columna `user_id`
  - **Exclusivo para validación local**
  - Documentado como "solo para validación local"
  - No incluir en entrega/merge/commits de producto

## Brechas de Validación (RESUELTAS)

### Runtime No Validado - HARNASS CORREGIDO

- **Problema 1:** Order de steps en workflow - los REVOKE fallaban en BD fresca
- **Problema 2:** `current_setting('app.user_id')` no definido - comportamiento impredecible
- **Problema 3:** Contexto JWT no aislado entre tests
- **Problema 4:** Cobertura incompleta de tests de seguridad

**Solución implementada:**
1. Reestructurado workflow: schema base ← migración UP ← tests (orden correcto)
2. Sustituido `current_setting('app.user_id')` por función `auth.uid()` con claim JWT via `app.jwt_sub`
3. Cada test configura explícitamente su claim JWT antes de operaciones
4. Añadidas 8 pruebas de seguridad nuevas para cobertura completa
5. Aislamiento por test: datos propios, SET ROLE propio, limpieza propia

### Arquitectura de Pruebas (corregida)

- **Framework:** Python + psycopg2
- **Entorno:** PostgreSQL 17 servicio GitHub Actions
- **Roles probados:** `anon`, `authenticated`, `service_role`
- **Contexto:** `SET ROLE` + `app.jwt_sub` claim JWT simulado
- **Tests diseñados:** 17 pruebas cubriendo todos los requisitos de seguridad

### Workflow de Validación (archivos corregidos)

- `.github/workflows/test-implementation-1.yml` - reordenado y corregido
- `test_implementation1.py` - con autenticación JWT y tests nuevos

## Aislamiento Verificado

- ✅ Repositorio original sin modificaciones nuevas (confirmado con `git status`)
- ✅ `lu-sandbox` inalterado
- ✅ Worktree `phase1_worktree` con archivos de producto + harness corregido
- ✅ No se ejecutó `supabase start` contra producción
- ✅ No se realizaron cambios en migraciones históricas
- ✅ No se conectó con Supabase remoto
- ✅ Tests aislados: cada uno con SET ROLE propio, datos propios, limpieza propia

## Veredicto Final

```
IMPLEMENTACIÓN 1 — HARNESS READY FOR MANUAL GITHUB ACTIONS EXECUTION
```

## Resumen de Correcciones Aplicadas

### 1. Workflow `.github/workflows/test-implementation-1.yml`

**Antes:** Steps desordenados: compat migration → migration UP → schema setup → tests
**Después:** Order correcto:
1. ✅ Iniciar PostgreSQL 17 efímero + healthcheck
2. ✅ Crear roles base y esquema previo a Implementación 1 (auth.users + profiles SIN columnas de consentimiento + función auth.uid())
3. ✅ Aplicar migración UP real exactamente una vez (view, grants, policies, trigger)
4. ✅ Ejecutar las 17 pruebas con contexto JWT correcto
5. ✅ Generar `test-results.json`
6. ✅ Publicar artifact incluso si fallan pruebas
7. ✅ Limpiar entorno con `if: always()`

**Importante:** El fixture (step 2) NO crea view, políticas, grants ni trigger que introduce la migración UP. Solo crea:
- auth.users table mínima
- profiles table SIN las 3 columnas de consentimiento (public_listing_consent, *_at, *_version)
- función auth.uid() que lee app.jwt_sub
- roles anon, authenticated, service_role
- Grants básicos iniciales (serán reemplazados por la migración UP)

### 2. Pruebas Python `test_implementation1.py`

**Cambios clave:**

**Autenticación sustituida:**
- ✅ Sustituido `current_setting('app.user_id')::uuid` por `auth.uid()`
- ✅ Creada función `auth.uid()` en fixture que lee `current_setting('app.jwt_sub', true)`
- ✅ Cada test autenticado configura su claim: `set_jwt_sub(cur, 'user-1'::UUID)` o `'user-2'::UUID`
- ✅ Al regresar a rol `postgres`, se limpia: `SET app.jwt_sub = NULL`

**Nuevas pruebas de seguridad (8 añadidas):**
1. ✅ Test 4: anon no consulta RUT
2. ✅ Test extra: anon no consulta phone
3. ✅ Test 7: authenticated actualiza first_name propio (y lo restaura)
4. ✅ Test 9: authenticated no modifica pjud_verified (y lo restaura)
5. ✅ Test 10: authenticated no modifica tokens (stripe_access_token denegado, confirma)
6. ✅ Test 11: authenticated no modifica perfil ajeno
7. ✅ Test consent withdrawal: perfil desaparece del directorio público y se restablece
8. ✅ Test trigger: timestamp y versión actualizados al cambiar consentimiento, se restablece
9. ✅ Test extra: authenticated no modifica stripe_email (no en whitelist)

**Aislamiento por test:**
- ✅ Cada test prepara sus propios datos
- ✅ Cada test establece rol y JWT explícitamente
- ✅ Cada test revierte sus modificaciones (al final o con try/except)
- ✅ No dependen orden de ejecución
- ✅ Tests negativos fallan si operación prohibida tiene éxito

**Cobertura frente requisitos:**
| # | Requerido | Estado |
|---|-----------|--------|
| 1 | anon consulta profiles_public | ✅ |
| 2 |anon no lee columnas privadas | ✅ |
| 3 |anon no ve abogados bloqueados | ✅ |
| 4 |anon no lee RUT/email/tokens | ✅ (RUT + phone añadidos) |
| 5 | authenticated consulta perfil propio | ✅ (auth.uid() correcto) |
| 6 | authenticated no ve perfil ajeno | ✅ |
| 7 | authenticated actualiza first_name propio | ✅ (nuevo test con restore) |
| 8 | authenticated no actualiza role | ✅ |
| 9 | authenticated no actualiza pjud_verified | ✅ (nuevo test con restore) |
| 10 | authenticated no actualiza tokens | ✅ (nuevo test stripe) |
| 11 | authenticated no modifica perfil ajeno | ✅ (nuevo test) |
| 12 | authenticated retira consentimiento | ✅ |
| 13 | perfil desaparece directorio | ✅ (con restore) |
| 14 | trigger actualiza timestamp/version | ✅ (con restore) |
| 15 | service_role mantiene permisos | ✅ |

### 3. Fidelidad del Fixture

**Schema previo a Implementación 1 (creado en fixture):**
- auth.users: id, email, raw_user_meta_data, created_at
- profiles: id, user_id, first_name, last_name, display_name, avatar_url, specialties, location, website, available_for_hire, rating, review_count, experience_years, hourly_rate_clp, contact_fee_clp, role, blocked, email, phone, rut, verification_message, verification_document, meet_link, stripe_access_token, stripe_refresh_token, stripe_email, profile_setup_completed, created_at, updated_at
- Roles: anon, authenticated, service_role
- Función: auth.uid() leyendo app.jwt_sub

**Objetos que crea la migración UP (después del fixture):**
- Columnas: public_listing_consent BOOLEAN, public_listing_consent_at TIMESTAMPTZ, public_listing_consent_version TEXT
- View: profiles_public con security_invoker=true
- Grants: SELECT por columna whitelist + SELECT (id)
- Políticas RLS: Public read with consent, Own profile read, Own profile update
- Trigger: trg_public_listing_consent

**Diferencias PostgreSQL puro vs Supabase:**
- **PostgreSQL puro:** `auth.uid()` función creada en fixture que lee setting, RLS policies evaluadas con SET ROLE
- **Supabase integration:** `auth.uid()` consulta auth.users usando JWT real, PostgREST automático, session management por headers
- **Limitación documentada:** "No afirmar que PostgreSQL puro valida PostgREST, Supabase Auth real ni comportamiento JWT en producción"

## Próximos Pasos para Ejecución

1. Revisar workflow `.github/workflows/test-implementation-1.yml` - CORREGIDO
2. Revisar pruebas Python `test_implementation1.py` - CORREGIDO con 17 tests
3. Ejecutar manualmente en GitHub Actions:
   - Ir a pestaña "Actions"
   - Seleccionar "Test Implementation 1"
   - Clic en "Run workflow"
   - Revisar artefacto `test-results.json`
4. Veredicto esperado: `POSTGRESQL RUNTIME TESTS PASSED / SUPABASE INTEGRATION NOT VALIDATED`

## Archivos Modificados en `phase1_worktree`

1. `.github/workflows/test-implementation-1.yml` - reordenado, esquema base primero
2. `test_implementation1.py` - 17 tests, auth.uid() con JWT, aislamiento
3. `INSPECTION_REPORT.md` - veredicto actualizado, documentación completa

## Confirmación de Aislamiento

- ✅ Repositorio original sin modificaciones nuevas
- ✅ `lu-sandbox` inalterado
- ✅ Solo los 3 archivos de producto + 2 archivos de harness en worktree
- ✅ No se ejecutó SQL remoto ni `supabase start`
- ✅ No se conectó con producción

## Veredicto Final

```
IMPLEMENTACIÓN 1 — HARNESS READY FOR MANUAL GITHUB ACTIONS EXECUTION
```

**Significado:** El harness ha sido corregido técnicamente y está listo para ejecución manual en GitHub Actions. Still no se declara Implementación 1 VALIDATED hasta que el workflow se ejecute y todos los tests pasen.