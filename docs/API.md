# API de l'application — `/api/app`

Toutes les routes répondent en JSON. Authentification : `Authorization: Bearer <token>` (obtenu via la connexion Discord).
Les réponses « signées » ont la forme `{ "payload": "<json en texte>", "signature": "<base64 Ed25519>" }` : **vérifier la signature sur la chaîne `payload` exacte** avec la clé publique embarquée, puis `JSON.parse(payload)`.

## Connexion Discord (flux « device »)
1. `POST /auth/device/start` → `{ device_code, user_code, verification_url, expires_in, interval }`. L'application ouvre `verification_url` dans le navigateur et affiche `user_code`.
2. L'utilisateur se connecte avec Discord sur le site, vérifie le code, clique **Autoriser** (page `/app/link`).
3. L'application interroge `POST /auth/device/poll { device_code }` toutes les `interval` s → `pending | expired | denied | ok { token, user }`.
4. `POST /auth/logout`, `GET /me`.

## Licences
- `POST /license/activate { key, hwid, device_name }` → `{ ok, license: <signé> }`. Erreurs : `invalid_key`, `not_owner`, `hwid_mismatch`, `already_used`, `expired`, `revoked`, `suspended`, `not_activated`.
- `POST /license/check { hwid }` → `{ ok, license: <signé> }` (à appeler au lancement et toutes les 24 h). `503 service_unavailable` → utiliser la période de grâce du jeton (`grace_until`).
- Jeton (payload) : `{ v, uid, hwid, type, license_until, issued_at, valid_until, grace_until }`.

## Contenus (licence valide requise, signés)
- `GET /catalog` → `{ version, items:[optimisation…] }` (voir `docs/CATALOGUE.md`).
- `GET /games` → `{ version, games:[{ slug, name, processes, optimizations, notes }] }`.
- `GET /gameconfig/fortnite` → `{ game, version, sha256, content, notes }` (404 `no_gameconfig` si aucun n'est distribué).

## Autres (jeton requis)
- `GET /config` (signé) → `{ maintenance, min_version, modules, announcements, server_time }`.
- `GET /update/check?version=1.0.0&channel=stable` (signé) → `{ available, release:{ version, url, sha256, size, changelog, mandatory } }`. Vérifier la signature **et** le SHA-256 du fichier avant installation.
- `POST /log { level, module, message, version }` — journaux d'erreurs minimaux (500 caractères, aucune donnée personnelle).
