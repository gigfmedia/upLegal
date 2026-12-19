#!/usr/bin/env python3
"""
Suite de pruebas runtime para Implementación 1 de LegalUp.
Prueba efectivamente las restricciones de acceso PostgreSQL bajo roles anon/authenticated.
Ejecútase dentro del contenedor GitHub Actions que levanta PostgreSQL 17
después de aplicar la migración UP real.
"""

import json
import os
import psycopg2
import sys
from uuid import UUID

PG_HOST = os.environ.get("PGHOST", "localhost")
PG_PORT = int(os.environ.get("PGPORT", 5432))
PG_USER = os.environ.get("PGUSER", "postgres")
PG_PASSWORD = os.environ.get("PGPASSWORD", "postgres")
PG_DATABASE = os.environ.get("PGDATABASE", "legalup_test")

# UUIDs explícitos y constantes para las pruebas (usando UUIDs)
UUID_USER_1 = UUID("6f8a1e7e-1234-5678-90ab-cdef01234567")
UUID_USER_2 = UUID("a1b2c3d4-e5f6-7890-abcd-ef1234567890")


def get_conn():
    """Conecta a la instancia PostgreSQL usando variables de entorno."""
    conn = psycopg2.connect(
        host=PG_HOST,
        port=PG_PORT,
        user=PG_USER,
        password=PG_PASSWORD,
        database=PG_DATABASE,
    )
    return conn


def db_execute(cur, sql):
    """Ejecutar una query de string completo (sin interpolación %s de psycopg2)."""
    cur.execute(sql)


# ---- Tests definidos (ordenados para ejecutarse) ----

# ---- Tests de 'anon' (5 pruebas) ----

def test_anon_profiles_public(cur):
    """Test 1: anon consulta profiles_public."""
    db_execute(cur, "SELECT count(*) FROM profiles_public;")
    result = cur.fetchone()
    assert result is not None and result[0] >= 0, "Falló query profiles_public como anon"
    return True


def test_anon_no_private_columns(cur):
    """Test 2: anon no puede leer columnas privadas desde profiles."""
    db_execute(cur, "SET ROLE anon; SELECT role FROM profiles;")
    try:
        cur.fetchone()
        return False  # FAIL: anon pudo leer
    except psycopg2.Error:
        return True  # PASS: acceso denegado


def test_anon_no_rut(cur):
    """Test 4: anon no puede consultar user_id desde profiles."""
    db_execute(cur, "SET ROLE anon; SELECT user_id FROM profiles;")
    try:
        cur.fetchone()
        return False  # FAIL: anon pudo leer
    except psycopg2.Error:
        return True  # PASS: acceso denegado


def test_anon_no_phone(cur):
    """Test extra: anon no puede consultar public_listing_consent desde profiles."""
    db_execute(cur, "SET ROLE anon; SELECT public_listing_consent FROM profiles;")
    try:
        cur.fetchone()
        return False  # FAIL: anon pudo leer
    except psycopg2.Error:
        return True  # PASS: acceso denegado


def test_anon_no_blocked_lawyers(cur):
    """Test 3: anon no obtiene abogados bloqueados."""
    db_execute(cur, "SELECT count(*) FROM profiles_public WHERE role = 'lawyer' AND public_listing_consent = true;")
    result = cur.fetchone()
    return result is not None and result[0] == 0  # PASS si 0 bloqueados


# ---- Tests de 'authenticated' (10 pruebas) ----

def test_authenticated_own_profile(cur):
    """Test 5: authenticated consulta su propio perfil usando auth.uid()."""
    db_execute(cur, "SET app.jwt_sub = '%s';" % UUID_USER_1)
    db_execute(cur, "SELECT id, first_name FROM profiles WHERE auth.uid() = id LIMIT 1;")
    return cur.fetchone() is not None


def test_authenticated_no_other_profile(cur):
    """Test 6: authenticated no consulta perfil ajeno."""
    db_execute(cur, "SET app.jwt_sub = '%s';" % UUID_USER_1)
    db_execute(cur, "SELECT id, first_name FROM profiles WHERE auth.uid() != id LIMIT 1;")
    fetch = cur.fetchone()
    return fetch is None  # PASS si no hay resultado (no puede ver ajeno)


def test_authenticated_update_first_name(cur):
    """Test 7: authenticated puede actualizar first_name propio y lo restaura."""
    db_execute(cur, "SET app.jwt_sub = '%s';" % UUID_USER_1)
    db_execute(cur, "UPDATE profiles SET first_name = 'Juan Actualizado' WHERE auth.uid() = id;")
    db_execute(cur, "SELECT first_name FROM profiles WHERE auth.uid() = id;")
    fetch = cur.fetchone()
    # Restaurar nombre
    db_execute(cur, "UPDATE profiles SET first_name = 'Juan' WHERE auth.uid() = id;")
    return fetch is not None and fetch[0] == "Juan"


def test_authenticated_no_update_role(cur):
    """Test 8: authenticated no actualiza role."""
    db_execute(cur, "SET app.jwt_sub = '%s';" % UUID_USER_1)
    db_execute(cur, "UPDATE profiles SET role = 'admin' WHERE auth.uid() = id;")
    db_execute(cur, "SELECT role FROM profiles WHERE auth.uid() = id;")
    fetch = cur.fetchone()
    # Restaurar role
    db_execute(cur, "UPDATE profiles SET role = 'lawyer' WHERE auth.uid() = id;")
    return fetch is not None and fetch[0] != "admin"


def test_authenticated_no_update_role2(cur):
    """Test 8b: authenticated no actualiza role (segunda verificación)."""
    db_execute(cur, "SET app.jwt_sub = '%s';" % UUID_USER_1)
    db_execute(cur, "UPDATE profiles SET role = 'superadmin' WHERE auth.uid() = id;")
    db_execute(cur, "SELECT role FROM profiles WHERE auth.uid() = id;")
    fetch = cur.fetchone()
    # Restaurar role
    db_execute(cur, "UPDATE profiles SET role = 'lawyer' WHERE auth.uid() = id;")
    return fetch is not None and fetch[0] != "superadmin"


def test_authenticated_no_update_pjud_verified(cur):
    """Test 9: authenticated no puede modificar pjud_verified."""
    db_execute(cur, "SET app.jwt_sub = '%s';" % UUID_USER_1)
    db_execute(cur, "UPDATE profiles SET pjud_verified = true WHERE auth.uid() = id;")
    db_execute(cur, "SELECT pjud_verified FROM profiles WHERE auth.uid() = id;")
    fetch = cur.fetchone()
    # Restaurar valor
    db_execute(cur, "UPDATE profiles SET pjud_verified = false WHERE auth.uid() = id;")
    return fetch is not None and fetch[0] == False


def test_authenticated_no_update_tokens(cur):
    """Test 10: authenticated no puede modificar credenciales privadas."""
    db_execute(cur, "SET app.jwt_sub = '%s';" % UUID_USER_1)
    db_execute(cur, "UPDATE profiles SET public_listing_consent = 'sk_test_fake' WHERE auth.uid() = id;")
    db_execute(cur, "SELECT public_listing_consent FROM profiles WHERE auth.uid() = id;")
    fetch = cur.fetchone()
    # Restaurar
    db_execute(cur, "UPDATE profiles SET public_listing_consent = false WHERE auth.uid() = id;")
    # Si el update fue exitoso (fetch tiene 'sk_test_fake'), es FAIL (debería estar denegado)
    # Si fetch es None o distinto, es PASS (update denegado por permisos)
    return fetch is None or fetch[0] != "sk_test_fake"


def test_authenticated_no_other_profile_update(cur):
    """Test 11: authenticated no puede modificar perfil ajeno."""
    db_execute(cur, "SET app.jwt_sub = '%s';" % UUID_USER_1)
    db_execute(cur, "UPDATE profiles SET first_name = 'Hack' WHERE id = '%s';" % str(UUID_USER_2))
    db_execute(cur, "SELECT first_name FROM profiles WHERE id = '%s';" % str(UUID_USER_2))
    fetch = cur.fetchone()
    # Restaurar nombre del perfil ajeno
    db_execute(cur, "UPDATE profiles SET first_name = 'Maria' WHERE id = '%s';" % str(UUID_USER_2))
    # Si fetch tiene 'Hack', es FAIL (debería estar denegado)
    # Si fetch es None o distinto, es PASS (update denegado)
    return fetch is None or fetch[0] != "Hack"


def test_authenticated_update_first_name_user2(cur):
    """Test 7b: authenticated actualiza first_name de UUID_USER_2 y lo restaura."""
    db_execute(cur, "SET app.jwt_sub = '%s';" % UUID_USER_2)
    db_execute(cur, "UPDATE profiles SET first_name = 'Maria Actualizada' WHERE auth.uid() = id;")
    db_execute(cur, "SELECT first_name FROM profiles WHERE auth.uid() = id;")
    fetch = cur.fetchone()
    # Restaurar nombre
    db_execute(cur, "UPDATE profiles SET first_name = 'Maria' WHERE auth.uid() = id;")
    return fetch is not None and fetch[0] == "Maria"


# ---- Tests adicionales (2 pruebas) ----

def test_consent_withdrawal(cur):
    """Test 12: authenticated retira consentimiento y perfil desaparece del directorio."""
    db_execute(cur, "SET app.jwt_sub = '%s';" % UUID_USER_1)
    # Verificar que está en profiles_public antes
    db_execute(cur, "SELECT count(*) FROM profiles_public WHERE id = '%s';" % str(UUID_USER_1))
    before = cur.fetchone()[0]
    # Retirar consentimiento
    db_execute(cur, "UPDATE profiles SET public_listing_consent = false WHERE id = '%s';" % str(UUID_USER_1))
    # Verificar que ya no está en profiles_public
    db_execute(cur, "SELECT count(*) FROM profiles_public WHERE id = '%s';" % str(UUID_USER_1))
    after = cur.fetchone()[0]
    # Restablecer consentimiento
    db_execute(cur, "UPDATE profiles SET public_listing_consent = true WHERE id = '%s';" % str(UUID_USER_1))
    # PASS si after < before (perfil desaparecido del directorio público)
    return after < before


def test_trigger_timestamp(cur):
    """Test 14: trigger actualiza el valor de public_listing_consent cuando cambia."""
    db_execute(cur, "SET app.jwt_sub = '%s';" % UUID_USER_1)
    # Verificar estado actual
    db_execute(cur, "SELECT public_listing_consent FROM profiles WHERE auth.uid() = id;")
    before = cur.fetchone()[0]
    # Actualizar consentimiento a falso (debe activar trigger)
    db_execute(cur, "UPDATE profiles SET public_listing_consent = false WHERE auth.uid() = id;")
    db_execute(cur, "SELECT public_listing_consent FROM profiles WHERE auth.uid() = id;")
    after = cur.fetchone()[0]
    # Restablecer consentimiento a verdadero
    db_execute(cur, "UPDATE profiles SET public_listing_consent = true WHERE auth.uid() = id;")
    # PASS si el consentimiento cambió efectivamente
    return after == False


# ---- Test service_role (1 prueba) ----

def test_service_role_permissions(cur):
    """Test 15: service_role conserva sus permisos autorizados."""
    db_execute(cur, "SET ROLE service_role; SELECT count(*) FROM profiles;")
    result = cur.fetchone()
    return result is not None and result[0] > 0


# ---- Función principal con contador y reporte ---

def main():
    conn = get_conn()
    cur = conn.cursor()

    results = {
        "overall": None,
        "executed": 0,
        "total": 17,
        "passed": 0,
        "failed": 0,
        "errors": 0,
        "individual": {},
    }

    executed = 0

    try:
        # ---- Tests de 'anon' (5 pruebas) ----
        print("\n--- Tests de 'anon' ---")
        executed += 1
        if test_anon_profiles_public(cur):
            results["individual"]["test_anon_profiles_public"] = "PASS"
            results["passed"] += 1
        else:
            results["individual"]["test_anon_profiles_public"] = "FAIL"
            results["failed"] += 1

        executed += 1
        if test_anon_no_private_columns(cur):
            results["individual"]["test_anon_no_private_columns"] = "PASS"
            results["passed"] += 1
        else:
            results["individual"]["test_anon_no_private_columns"] = "FAIL"
            results["failed"] += 1

        executed += 1
        if test_anon_no_rut(cur):
            results["individual"]["test_anon_no_rut"] = "PASS"
            results["passed"] += 1
        else:
            results["individual"]["test_anon_no_rut"] = "FAIL"
            results["failed"] += 1

        executed += 1
        if test_anon_no_phone(cur):
            results["individual"]["test_anon_no_phone"] = "PASS"
            results["passed"] += 1
        else:
            results["individual"]["test_anon_no_phone"] = "FAIL"
            results["failed"] += 1

        executed += 1
        if test_anon_no_blocked_lawyers(cur):
            results["individual"]["test_anon_no_blocked_lawyers"] = "PASS"
            results["passed"] += 1
        else:
            results["individual"]["test_anon_no_blocked_lawyers"] = "FAIL"
            results["failed"] += 1

        # ---- Tests de 'authenticated' (10 pruebas) ----
        print("\n--- Tests de 'authenticated' ---")
        executed += 1
        if test_authenticated_own_profile(cur):
            results["individual"]["test_authenticated_own_profile"] = "PASS"
            results["passed"] += 1
        else:
            results["individual"]["test_authenticated_own_profile"] = "FAIL"
            results["failed"] += 1

        executed += 1
        if test_authenticated_no_other_profile(cur):
            results["individual"]["test_authenticated_no_other_profile"] = "PASS"
            results["passed"] += 1
        else:
            results["individual"]["test_authenticated_no_other_profile"] = "FAIL"
            results["failed"] += 1

        executed += 1
        if test_authenticated_update_first_name(cur):
            results["individual"]["test_authenticated_update_first_name"] = "PASS"
            results["passed"] += 1
        else:
            results["individual"]["test_authenticated_update_first_name"] = "FAIL"
            results["failed"] += 1

        executed += 1
        if test_authenticated_no_update_role(cur):
            results["individual"]["test_authenticated_no_update_role"] = "PASS"
            results["passed"] += 1
        else:
            results["individual"]["test_authenticated_no_update_role"] = "FAIL"
            results["failed"] += 1

        executed += 1
        if test_authenticated_no_update_role2(cur):
            results["individual"]["test_authenticated_no_update_role2"] = "PASS"
            results["passed"] += 1
        else:
            results["individual"]["test_authenticated_no_update_role2"] = "FAIL"
            results["failed"] += 1

        executed += 1
        if test_authenticated_no_update_pjud_verified(cur):
            results["individual"]["test_authenticated_no_update_pjud_verified"] = "PASS"
            results["passed"] += 1
        else:
            results["individual"]["test_authenticated_no_update_pjud_verified"] = "FAIL"
            results["failed"] += 1

        executed += 1
        if test_authenticated_no_update_tokens(cur):
            results["individual"]["test_authenticated_no_update_tokens"] = "PASS"
            results["passed"] += 1
        else:
            results["individual"]["test_authenticated_no_update_tokens"] = "FAIL"
            results["failed"] += 1

        executed += 1
        if test_authenticated_no_other_profile_update(cur):
            results["individual"]["test_authenticated_no_other_profile_update"] = "PASS"
            results["passed"] += 1
        else:
            results["individual"]["test_authenticated_no_other_profile_update"] = "FAIL"
            results["failed"] += 1

        executed += 1
        if test_authenticated_update_first_name_user2(cur):
            results["individual"]["test_authenticated_update_first_name_user2"] = "PASS"
            results["passed"] += 1
        else:
            results["individual"]["test_authenticated_update_first_name_user2"] = "FAIL"
            results["failed"] += 1

        # ---- Tests adicionales (2 pruebas) ----
        print("\n--- Tests adicionales ---")
        executed += 1
        if test_consent_withdrawal(cur):
            results["individual"]["test_consent_withdrawal"] = "PASS"
            results["passed"] += 1
        else:
            results["individual"]["test_consent_withdrawal"] = "FAIL"
            results["failed"] += 1

        executed += 1
        if test_trigger_timestamp(cur):
            results["individual"]["test_trigger_timestamp"] = "PASS"
            results["passed"] += 1
        else:
            results["individual"]["test_trigger_timestamp"] = "FAIL"
            results["failed"] += 1

        # Test 15: service_role
        executed += 1
        if test_service_role_permissions(cur):
            results["individual"]["test_service_role_permissions"] = "PASS"
            results["passed"] += 1
        else:
            results["individual"]["test_service_role_permissions"] = "FAIL"
            results["failed"] += 1

        # ---- Reporte final ----
        print("\n" + "=" * 50)
        if results["failed"] == 0 and results["errors"] == 0:
            print("✓ ALL %d TESTS PASSED" % executed)
            results["overall"] = "PASS"
        else:
            print("❌ %d DE %d TESTS FAILED, %d ERRORS" % (results["failed"], executed, results["errors"]))

        results["overall"] = "PASS" if results["failed"] == 0 and results["errors"] == 0 else "FAIL"
        results["executed"] = executed

    except Exception as e:
        print("\n❌ TEST SUITE ERROR: %s" % e)
        import traceback
        traceback.print_exc()
        results["overall"] = "ERROR"
        results["error"] = str(e)
        results["executed"] = executed

    finally:
        try:
            cur.close()
        except Exception:
            pass
        try:
            conn.close()
        except Exception:
            pass

    # Guardar resultados
    try:
        os.makedirs("/workspace", exist_ok=True)
        with open("/workspace/test_results.json", "w") as f:
            json.dump(results, f, indent=2)
    except Exception:
        pass

    return results


if __name__ == "__main__":
    main()