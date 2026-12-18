# VAYRON — Bot Discord + Boutique + Panel staff

Un seul processus Node.js lance : le **bot Discord** (discord.js v14), le **site e-commerce** (Express + EJS), le **panel staff** et la **base SQLite** persistante (`data/vayron.db`).

## Fonctionnalités
- **Tickets** (salon `1576729627114741881`) : panneau à boutons (Support / Achat / Autre), salon privé auto, fermeture / réouverture / suppression, transcript HTML (envoyé aux logs + MP du créateur), logs.
- **Modération** : `/ban` `/kick` `/warn` `/tempban` `/clearsanction` `/casier` — sanctions stockées avec ID unique, modérateur, motif, date, durée. Les tempbans sont levés automatiquement (vérification toutes les 30 s, basée sur la base : fonctionne après redémarrage).
- **Licences** : à chaque achat validé d'un produit « avec clé », une clé `VAYR-XXXXX-XXXXX-XXXXX-XXXXX` est créée dans **Supabase**, liée au **HWID du premier PC** qui l'utilise. Durées : usage unique, 1 semaine, 1 mois, à vie (choisies par produit dans le panel). Le rôle acheteur `1576837085074165830` est donné automatiquement.
- **Images produits** : envoi depuis le PC dans le panel (stockage Supabase, ou disque en secours).
- **Commandes Discord en plus** : `/giveaway` (start/end/reroll/list), `/annonce`, `/sondage`, `/ticket` (creer/ajouter/retirer/renommer), `/convocation`, `/key` (generer/info/reset_hwid/revoquer/restaurer), `/userinfo`, `/ping`, mini-jeux `/morpion` `/pfc` `/pileouface` `/de` `/8ball`.
- **Messages** : `/clear`, `/clear_member`, `/clearall` (recrée le salon à l'identique : nom, position, catégorie, permissions, sujet, slowmode, NSFW… avec confirmation par bouton).
- **Site** : accueil, boutique, fiche produit, FAQ, contact, connexion Discord OAuth2, commande, paiement (PayPal / virement / paysafecard via ticket), confirmation + livraison, « Mes commandes ».
- **Panel staff** (`/admin`) : dashboard (ventes, revenus, graphique, top produits), CRUD produits (prix, description, image, catégorie, activation, livraison), commandes & statuts de livraison, acheteurs, logs.
- **Sécurité** : accès panel = rôle OWNER ou CO-OWNER, **re-vérifié sur le serveur à chaque requête** via les vrais rôles Discord ; CSRF, sessions en base (cookie HttpOnly, 7 jours), CSP/Helmet, rate-limit, requêtes SQL préparées, échappement EJS, prix lu en base (jamais côté client), statut PayPal toujours relu auprès de PayPal (jamais cru sur parole), contrôle montant + devise + référence.

## Rôles
| Rôle | ID | Droits |
|---|---|---|
| OWNER | `1576731519924314284` | Panel web, `/clearall`, `/clearsanction`, `/ticketpanel` + modération |
| CO-OWNER | `1576731801198526664` | idem |
| `STAFF_ROLE_IDS` (optionnel) | .env | Modération courante + gestion des tickets (pas le panel) |

## Installation
**Prérequis** : Node.js ≥ 22.13 (SQLite intégré, aucune compilation), un serveur Discord, et au moins un mode de paiement configuré (PayPal, virement ou paysafecard via ticket).

1. `npm install`
2. `cp .env.example .env` puis remplir les valeurs.
3. `npm start`

### 1. Application Discord (https://discord.com/developers/applications)
- **Bot** : copier le token → `DISCORD_TOKEN`. Activer les intents privilégiés **SERVER MEMBERS INTENT** et **MESSAGE CONTENT INTENT**.
- **OAuth2** : copier Client ID / Secret → `DISCORD_CLIENT_ID`, `DISCORD_CLIENT_SECRET`. Ajouter la redirection **`<BASE_URL>/auth/callback`** (ex. `http://localhost:3000/auth/callback`).
- **Invitation du bot** (scopes `bot` + `applications.commands`) avec les permissions : Gérer les salons, Gérer les messages, Expulser, Bannir, Voir les salons, Envoyer des messages, Intégrer des liens, Joindre des fichiers, Lire l'historique.
- **Le rôle du bot doit être placé au-dessus** des rôles qu'il doit modérer.
- `GUILD_ID` : ID du serveur VAYRON (mode développeur → clic droit → Copier l'identifiant).
- `LOG_CHANNEL_ID` (et variantes par catégorie) : salons où le bot envoie les logs.

### 2. Tickets
Une fois le bot lancé, un OWNER/CO-OWNER exécute **`/ticketpanel`** : le panneau est publié dans le salon `1576729627114741881`. Les textes se personnalisent dans `src/config.js` (section `messages`). `TICKET_CATEGORY_ID` (optionnel) range les tickets dans une catégorie.

### 3. Paiements
Chaque mode s'active dès que ses variables `.env` sont remplies (sinon il n'apparaît pas au checkout).

**PayPal** — https://developer.paypal.com → Apps & Credentials : créer une app, copier `PAYPAL_CLIENT_ID` / `PAYPAL_CLIENT_SECRET`. `PAYPAL_ENV=sandbox` pour tester, `live` en production. Aucun webhook à configurer : au retour du client, le serveur capture le paiement et vérifie montant, devise et référence.

**paysafecard (manuel, via ticket Discord)** — `PAYSAFECARD_VIA_TICKET=true` affiche l'option au checkout. Le client obtient une commande « en attente » avec sa référence `VAY-XXXXXX` et la consigne d'ouvrir un ticket « Achat » ; le staff gère le paiement dans le ticket puis clique **✔ Valider le paiement** dans `/admin/orders`. Aucun code paysafecard n'est collecté ni stocké par le site.

**Virement bancaire** — renseigner `BANK_HOLDER`, `BANK_IBAN` (+ `BANK_BIC`, `BANK_NAME`). Le client reçoit l'IBAN et une référence unique `VAY-XXXXXX` ; la commande reste « en attente » jusqu'à ce qu'un OWNER/CO-OWNER clique **✔ Valider le paiement** dans `/admin/orders` (livraison + MP Discord automatiques). Chaque nouvelle commande est loguée dans le salon de logs. Bouton « Rejeter » disponible.

Remboursements : à effectuer chez PayPal / votre banque / via le ticket, puis « Remboursée » dans le panel.

### 4. Supabase (clés de licence + images)
1. Créez un projet sur https://supabase.com.
2. **SQL Editor** → collez tout le contenu de `supabase/schema.sql` → **Run**. (Crée la table `licenses` protégée, la fonction `redeem_license` et le bucket public `product-images`.)
3. **Settings → API** : copiez *Project URL* → `SUPABASE_URL`, et la clé **service_role** → `SUPABASE_SERVICE_KEY`. ⚠️ La clé service_role est secrète : uniquement dans le `.env` du serveur, jamais dans l'application ni sur GitHub.
4. Dans le panel, éditez un produit → « Clé de licence générée à l'achat » → choisissez la durée.

**Pour l'application (à créer plus tard)** : elle utilise la clé **anon** (publique) et appelle la fonction, jamais la table :
```
POST <SUPABASE_URL>/rest/v1/rpc/redeem_license
Headers : apikey: <ANON_KEY>   Authorization: Bearer <ANON_KEY>   Content-Type: application/json
Body    : {"p_key":"VAYR-XXXXX-XXXXX-XXXXX-XXXXX","p_hwid":"<HWID du PC>"}
Réponse : {"ok":true,"type":"month","expires_at":"...","first_activation":true}
Erreurs : invalid_key | revoked | hwid_mismatch | already_used | expired | invalid_request
```
Règles : 1re utilisation = liaison au HWID ; ensuite seul ce HWID est accepté ; semaine/mois démarrent à la 1re activation ; « usage unique » = consommée dès la 1re activation. `/key reset_hwid` permet au staff de délier une clé (changement de PC). Note : un HWID calculé côté client peut être imité par un utilisateur avancé — protégez/obfusquez l'application.

### 5. Hébergement
**Netlify ne peut pas héberger ce projet** : Netlify = pages statiques + fonctions éphémères (quelques secondes). Le bot Discord doit rester connecté 24h/24, et le site utilise une base SQLite persistante : il faut un serveur Node qui tourne en continu. Solutions : **Railway** (le plus simple), Render, ou un VPS (OVH, Hetzner…) avec `pm2`.

**Railway — pas à pas**
1. Créez un dépôt **privé** sur GitHub et envoyez-y le dossier (le `.gitignore` exclut `.env` et `node_modules`) :
   `git init` → `git add .` → `git commit -m "vayron"` → `git remote add origin <url>` → `git push -u origin main`.
2. https://railway.com → *New Project* → *Deploy from GitHub repo* → choisissez le dépôt.
3. Onglet **Variables** : copiez toutes les lignes de votre `.env` (sauf `PORT`, fourni par Railway). Ajoutez `NODE_ENV=production` et `DATA_DIR=/app/data`.
4. Onglet **Volumes** (ou clic droit sur le service → *Attach Volume*) : créez un volume monté sur **`/app/data`** — sinon la base SQLite est effacée à chaque redéploiement.
5. **Settings → Networking → Generate Domain** : vous obtenez `https://xxx.up.railway.app` (ou *Custom Domain* pour votre propre domaine, en créant l'enregistrement CNAME indiqué chez votre registrar).
6. Mettez `BASE_URL=https://votre-domaine` dans les variables (le service redémarre).
7. Portail Discord → OAuth2 → ajoutez la redirection `https://votre-domaine/auth/callback`.
8. PayPal : passez en `PAYPAL_ENV=live` avec les clés *Live*.
9. Vérifiez dans l'onglet **Logs** : « Bot connecté » et « Site VAYRON ».
Les tarifs et libellés de Railway évoluent : vérifiez-les sur leur site.

### 6. Premier lancement
Trois produits d'exemple **désactivés** sont créés : modifiez-les (prix, image, lien de livraison) puis activez la vente dans `/admin/products`.

## Production
- `NODE_ENV=production`, `BASE_URL=https://votre-domaine`, derrière un reverse-proxy HTTPS (Nginx/Caddy) vers `PORT`.
- Process manager : `pm2 start src/index.js --name vayron`.
- Sauvegardez régulièrement `data/vayron.db`.

## Structure
```
src/
  index.js            point d'entrée (bot + site)
  config.js           configuration (.env) + messages personnalisables
  db.js               schéma SQLite
  logger.js           logs base + salons Discord
  permissions.js      OWNER / CO-OWNER / staff
  licenses.js, roles.js  clés Supabase, rôle acheteur
  bot/                index, scheduler, tickets, giveaway, commands/{moderation,messages,utility,games,keys}
  web/                server, auth (sessions/CSRF/rôles), routes/{public,auth,admin},
                      services/{orders,payments,upload,seed}, views/ (EJS), public/ (CSS, JS)
```

`supabase/schema.sql` : table des licences, fonction `redeem_license`, bucket d'images.

---
# VAYRON OPTIMIZER — écosystème (phase 1 : backend)

Voir `docs/ARCHITECTURE.md`, `docs/API.md`, `docs/CATALOGUE.md`, `docs/ROADMAP.md`.

## Nouveautés de cette phase
- **Panel Staff Discord** (`/staff`) relié au bot : historique complet des sanctions (recherche, filtres, tri, pagination, export CSV), application de sanctions **réellement exécutées par le bot** (warn, kick, ban, tempban, timeout, unban, fin de timeout), levée de sanctions (jamais de suppression), membres, absences + calendrier + notifications, statistiques, permissions par membre, logs.
- **Commandes** : `/timeout`, `/untimeout`, `/unban` ajoutées ; `/clearsanction` **lève** désormais les sanctions (elles restent dans l'historique) ; `/casier` affiche le statut.
- **API pour l'application** (`/api/app/*`) : connexion Discord, licences liées au compte + HWID, catalogue, jeux, GameConfig Fortnite, mises à jour, annonces — contenus signés.
- **Administration** (`/admin/app`) : catalogue, jeux, GameConfig, versions, annonces, réglages, licences.

## Mise à jour d'une installation existante
1. Remplacez `src/`, `docs/`, `scripts/`, `test/`, `package.json`, `README.md`, `.env.example`, `supabase/` ; gardez `.env` et `data/` (la base est migrée automatiquement).
2. **Supabase** → SQL Editor → collez et lancez `supabase/002_suspend_and_app.sql` (après `schema.sql`).
3. Générez la clé de signature : `node scripts/gen-keys.js` → mettez `APP_SIGNING_PRIVATE_KEY` dans `.env` (la clé publique sera embarquée dans l'application).
4. Optionnel : `STAFF_CHANNEL_ID` (notifications d'absences).
5. Redémarrez. Sur `/staff/perms`, accordez des permissions aux membres du staff (par défaut ils n'ont accès à rien d'autre qu'à leurs propres absences).

## Tests
`npm test` (25 tests : sécurité du catalogue, signatures, licences, sanctions bout-en-bout avec un faux client Discord, absences, permissions). `node scripts/check-views.js` vérifie la syntaxe des templates.

## Rôles du staff gérés depuis le site
Page `/staff/roles` (OWNER / CO-OWNER) : ID du rôle Discord + titre (Fondateur, Responsable staff, Administrateur, Modérateur, Support…) + permissions (26 au choix, avec modèles). Les permissions s'appliquent au site ET aux commandes du bot. Autres pages : `/staff/roles/assign` (ajouter/retirer un rôle à un membre par ID), `/staff/messages` (supprimer des messages d'un salon), `/staff/perms` (ajustements individuels). Les rôles de `STAFF_ROLE_IDS` donnent l'accès au panel sans permission tant qu'ils ne sont pas configurés ici.

## Installation complète (nouvelle installation ou mise à jour)
1. Remplacez tous les fichiers par ceux du zip **sauf `.env` et le dossier `data/`** (gardez-les). Supprimez `node_modules` et `package-lock.json`, puis `npm install`.
2. Supabase → SQL Editor : lancez `supabase/schema.sql`, puis `supabase/002_suspend_and_app.sql`.
3. `node scripts/gen-keys.js` → copiez `APP_SIGNING_PRIVATE_KEY` dans `.env`.
4. Comparez votre `.env` avec `.env.example` et ajoutez les lignes manquantes (`STAFF_CHANNEL_ID`, `APP_SIGNING_PRIVATE_KEY`, `ONE_TIME_HOURS`, `SUPABASE_*`…).
5. `npm start`.
