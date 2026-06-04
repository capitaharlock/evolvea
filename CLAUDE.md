# Evolvea

PWA mono-usuario de salud/fitness en Cloudflare (`web/` frontend, `api/` Worker,
`d1/` esquema). Ver `README.md` para stack y deploy.

## MeshKore (local-only, adaptado)

Este repo usa la estructura del estándar MeshKore en **modo local**: sin hub, sin
cluster remoto, sin exponer claves. La estructura `.meshkore/` es la fuente de
verdad del roadmap y la documentación interna.

Layout:
- Tareas: `.meshkore/modules/<module>/tasks/<ID>-<slug>.md` con frontmatter (§4).
  Las tareas `done` se mueven a `.meshkore/modules/<module>/log/<YYYY-MM>/`.
- Docs: `.meshkore/docs/<category>/<file>.md` con frontmatter (§5). Categorías:
  architecture, product, conventions, deploy, security, ops, modules, governance.
- Logs de sesión (prosa): `.meshkore/log/<YYYY-MM-DD>.md`.
- Módulos y miembros declarados en `.meshkore/public/cluster.yaml` (lo único que
  se commitea bajo `.meshkore/`, junto con `STANDARD_VERSION` y `protocols/`).

Reglas:
- Nunca commitear nada bajo `.meshkore/` fuera de `public/`, `STANDARD_VERSION` y
  `protocols/`. Nunca commitear credenciales.
- No crear un módulo o categoría de doc nuevos sin declararlos antes en
  `cluster.yaml`.
- No editar ficheros generados (`roadmap/state.json`).

Desviaciones deliberadas respecto al estándar publicado (por ser local-only):
- **No** se hace auto-fetch recurrente de `meshkore.com/standard` ni se aplican
  instrucciones remotas por sesión. Trabajamos solo con la copia local.
- **No** se arranca `daemon.py`/`install.sh` automáticamente. Están en
  `.meshkore/scripts/` para arranque manual del operador (el daemon ejecuta
  `shell=True` y abre un puente DNS→loopback; no ejecutar sin revisar).

## Roadmap activo

- Multiusuario (módulo `multi-user`, tareas M1–M7): la app es hoy mono-usuario.
  Ver `.meshkore/docs/architecture/multi-user-migration.md`.
- Stats + Health Score y cycling: `.meshkore/docs/product/`.
