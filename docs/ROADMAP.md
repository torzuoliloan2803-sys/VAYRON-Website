# Feuille de route — VAYRON OPTIMIZER

| Phase | Contenu | État |
|---|---|---|
| **1 — Backend & panels** | Panel staff Discord (sanctions, absences, stats, permissions), API app, licences compte+HWID, catalogue, jeux, GameConfig, mises à jour, admin, tests, docs | ✅ Livrée (testée : 22 tests ; non testée en production) |
| **2 — Application Windows (cœur)** | Application (Electron) : connexion Discord, licence, dashboard matériel réel, catalogue, moteur d'optimisation avec sauvegarde / restauration / vérification, point de restauration Windows, historique | ⏳ À faire |
| **3 — Modules** | Détection des jeux + profils + automatisation, GameConfig Fortnite, debloat, diagnostic RAM, BIOS, GPU/stockage/réseau/énergie, maintenance, processus | ⏳ À faire |
| **4 — Distribution** | Installateur signé, mises à jour automatiques, documentation utilisateur, politique de confidentialité | ⏳ À faire |

Contraintes à connaître : le développement et les tests des fonctions Windows (registre, services, restauration système, SMART, températures) nécessitent une machine Windows ; la signature de code de l'installateur nécessite un certificat acheté séparément ; le GameConfig Fortnite sera ajouté dès que vous fournirez le fichier.
