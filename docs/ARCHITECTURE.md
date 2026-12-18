# Architecture de l'écosystème VAYRON

```
 ┌────────────────────┐   HTTPS (Bearer, réponses signées)   ┌──────────────────────────────────────────┐
 │ VAYRON OPTIMIZER   │ ───────────────────────────────────► │ Backend central (ce dépôt : 1 processus) │
 │ (application Win.) │ ◄─────────────────────────────────── │  • Site boutique + panels (Express/EJS)  │
 └────────────────────┘                                       │  • API /api/app/*                        │
        ▲ connexion Discord (flux « device »)                 │  • Bot Discord (discord.js)              │
        │ via la page /app/link du site                       │  • SQLite (data/vayron.db)               │
 ┌──────┴─────────┐                                           └───────────────┬──────────────────────────┘
 │ Navigateur     │                                                           │ REST (clé service_role, serveur seul)
 └────────────────┘                                                           ▼
                                                                  Supabase : licences (HWID), images
```

## Modules (dossier `src/`)
| Module | Rôle |
|---|---|
| `moderation-core.js` | **Un seul chemin** pour toute sanction (slash commands ET panel) : vérifie hiérarchie + droits du bot, exécute via Discord, enregistre, historise, trace la requête. |
| `sanction-status.js`, `absence-status.js`, `staffperms.js` | Logique pure (statuts, absences, permissions) — testée. |
| `web/routes/staff.js` | Panel staff Discord : sanctions, membres, absences, calendrier, stats, permissions, logs. |
| `web/routes/appapi.js` | API de l'application : connexion Discord, licences, catalogue, jeux, GameConfig, mises à jour, config. |
| `web/routes/adminapp.js` | Administration : catalogue, jeux, GameConfig Fortnite, versions, annonces, réglages, licences. |
| `app/safety.js`, `validate.js` | Règles de sécurité du catalogue (module pur, partagé avec l'application). |
| `app/sign.js`, `license-eval.js`, `semver.js` | Signatures Ed25519, évaluation des licences, versions. |
| `licenses.js` | Accès Supabase (clés, HWID, statuts). |

## Modèle de sécurité
- **Aucune action fiée à l'interface** : chaque route du panel appelle `requirePanel` (rôles Discord relus via le bot à chaque requête) puis `needPerm`.
- **Permissions** : OWNER/CO-OWNER = tout ; membres du staff = uniquement les permissions accordées (`/staff/perms`).
- **Historique** : une sanction n'est jamais supprimée, seulement *levée* (`revoked_at`) ; chaque changement est un événement horodaté.
- **Catalogue déclaratif** : l'application n'exécute que des actions `registry` / `service` / `powercfg` validées par liste blanche + liste noire (Defender, pare-feu, services critiques…). Pas de commande libre : un backend compromis ne peut pas exécuter de code sur les PC.
- **Contenus signés** (Ed25519) : catalogue, jeux, GameConfig, mises à jour, jeton de licence. Clé privée côté serveur uniquement.
- **Licences** : liées au compte Discord (propriétaire) ET au HWID (liaison atomique dans Postgres). Jeton de licence valable 24 h + grâce hors-ligne 7 j (jamais au-delà de la fin de licence).
- **Secrets** : uniquement dans `.env` du serveur ; la clé `service_role` n'est jamais envoyée à l'application.

## Limites connues (honnêteté)
- Un client Windows peut toujours être analysé/patché par un utilisateur déterminé : la vérification de signature et de licence côté client dissuade, elle n'est pas inviolable. Le contrôle fort reste côté serveur (accès aux contenus réservé aux licences valides).
- Le HWID est calculé côté client : il peut être usurpé par un utilisateur avancé.
- « Usage unique » est interprété comme : la clé ne s'active qu'une fois, puis reste valable `ONE_TIME_HOURS` (24 h par défaut). À ajuster selon votre définition.
