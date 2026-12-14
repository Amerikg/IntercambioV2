# Intercambio familiar

Web independiente basada en `Amerikg/Intercambio-App`. Conserva su diseño,
la nieve, el inicio por código, las confirmaciones, el tablero y la animación
del sorteo. No contiene participantes ni credenciales del intercambio original.

Esta versión usa **el mismo proyecto Supabase**, pero sus tablas y funciones
tienen el prefijo `hermana_` y sus datos privados están en el esquema
`hermana_private`. No modifica las tablas ni funciones originales. Ambas webs
comparten Supabase Auth, sus usuarios, configuración de correo, recursos y
propietarios. No hay fecha límite ni restricciones por familia.

## Preparar Supabase

1. Haz una copia de seguridad del proyecto existente y confirma que no existan
   objetos con el prefijo `hermana_` ni el esquema `hermana_private`. Si existen,
   detente: la migración no está diseñada para sobrescribirlos.
2. En **SQL Editor**, ejecuta una sola vez y en este orden
   `supabase/migrations/20261214000000_intercambio.sql` y
   `supabase/migrations/20261214010000_registro_por_nombre.sql`. Si ya ejecutaste
   la primera, ejecuta únicamente la segunda. Ambas migraciones son
   transaccionales; no usan los datos originales ni conceden roles automáticamente.
3. En **Project Settings → API**, copia la URL y la clave pública `anon` o
   publishable **del proyecto compartido** en `supabase-config.js`. Estos
   valores son visibles para cualquier visitante: jamás uses `service_role`,
   claves secretas, contraseñas ni claves SMTP.
4. Comprueba en **Authentication → Providers → Email** que estén habilitados
   el acceso por correo y la creación de usuarios, y en **Authentication → Email
   Templates → Magic Link** que el mensaje incluya `{{ .Token }}` para enviar un
   código. Configura SMTP y los límites apropiados. Estos ajustes afectan también
   la web original: revísalos antes de cambiarlos.
5. Abre la nueva web y entra una vez con cada correo de las dos administradoras,
   verificando el código. Aunque todavía no estén registradas como participantes,
   así se crean sus cuentas de Auth. Si ya tenían cuenta en el proyecto compartido,
   se reutiliza. No es necesario añadirlas como participantes para administrar.
6. En SQL Editor, sustituye los dos marcadores por los correos acordados y ejecuta:

   ```sql
   do $$
   declare
     correos text[] := array['CORREO_ADMIN_1', 'CORREO_ADMIN_2'];
   begin
     if (select count(distinct lower(email)) from auth.users
         where lower(email) = any (select lower(unnest(correos)))
           and email_confirmed_at is not null) <> 2 then
       raise exception 'Se requieren dos cuentas distintas con correo confirmado';
     end if;
     insert into public.hermana_admin_users (user_id)
     select id from auth.users
     where lower(email) = any (select lower(unnest(correos)))
       and email_confirmed_at is not null
     on conflict do nothing;
   end $$;
   ```

   Solo los propietarios o personas autorizadas con acceso al editor SQL deben
   ejecutar esto. Cada administradora debe volver a cargar la web después.
7. Una administradora agrega los nombres desde el panel. Cada participante entra
   con su correo, verifica el código y solicita su nombre en Inicio. Una
   administradora verifica que nombre y correo correspondan a la persona real y
   aprueba o rechaza la solicitud en Administración. La persona puede pulsar
   «Actualizar estado» para consultar la respuesta. Si una administradora
   participa, también solicita y vincula su nombre; la otra puede administrar
   sin participar.

## Publicar

1. Crea **otro repositorio**, distinto del original, con estos archivos.
2. En Vercel importa ese nuevo repositorio. Usa el preset **Other**, raíz del
   proyecto y comando de build `npm run build`. `vercel.json` establece `dist`
   como directorio de salida; si en Project Settings hay una configuración que
   lo sobrescribe, cámbiala también a `dist`. Incluye `supabase-config.js` con
   los valores públicos en el repositorio nuevo.
3. En Supabase, agrega el dominio de la nueva web a **Authentication → URL
   Configuration → Redirect URLs**, conservando los dominios existentes. Cambiar
   la Site URL, plantillas, proveedores o configuración de Auth afecta ambas
   aplicaciones; no elimines ni sustituyas la configuración anterior.
4. Abre la URL publicada, verifica el inicio por código y prueba las funciones
   con cuentas reales autorizadas antes de usarla para el intercambio.

Para una vista local, completa `supabase-config.js`, ejecuta `npm run dev` y
abre la dirección indicada. Detén el servidor con Ctrl+C. Necesitas Node.js
20.12 o posterior. El comando genera `dist` al arrancar: si cambias la
configuración o el código, detén y reinicia el servidor.

## Funcionamiento y privacidad

- Las administradoras agregan o eliminan integrantes y pueden responder su
  asistencia. No hay plazo automático. Deben responderse todas las asistencias;
  se requieren al menos dos asistentes.
- Para autorizar el sorteo, todos los asistentes deben tener un correo verificado
  y una cuenta vinculada. La autorización bloquea la lista, las solicitudes,
  los correos y las confirmaciones; después cualquiera de las administradoras
  puede ejecutar el sorteo una sola vez.
- Si el sorteo ya se autorizó antes de instalar la segunda migración, se
  conserva el acceso de las personas cuyo correo ya había sido registrado en la
  primera versión, incluso si todavía no habían iniciado sesión.
- Supabase aplica RLS: cada participante, incluso una administradora
  participante, solo puede consultar su propia fila de asignación. Un
  administrador que no participe no obtiene ninguna. El procedimiento que crea
  el sorteo no devuelve los resultados. El tablero es visible para participantes
  vinculados y administradoras.
- Con pocos participantes pueden deducirse otros resultados; por ejemplo, con
  dos o tres, conocer una asignación determina las demás. No compartas cuentas ni códigos:
  cualquiera que controle el correo de un participante puede acceder como él.
- Un propietario del proyecto, alguien con acceso SQL privilegiado o una clave
  `service_role` puede consultar todos los datos. El aislamiento tampoco protege
  contra cambios maliciosos de esas personas. Ambas webs comparten ese límite.

## Pruebas

Con Node.js instalado, ejecuta `npm ci` y `npm test`. Las pruebas crean una base
PostgreSQL temporal en memoria con PGlite; comprueban RLS, administradoras,
participantes, asignación sin autoasignaciones, bloqueo del sorteo y que algunos
objetos originales simulados no se alteren. No se conectan al proyecto real ni
sustituyen una prueba de integración con Auth y Supabase antes de publicar.
