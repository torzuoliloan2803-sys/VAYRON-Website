# Catalogue d'optimisations

Chaque entrée (JSON) : `id`, `name`, `description`, `category`, `goal`, `level` (recommended|advanced|expert), `risk` (low|medium|high),
`evidence` (`documented` = documenté par l'éditeur / `community` = réglage communautaire à effet variable), `windows` (["10"], ["11"] ou les deux),
`hardware` (any|system-ssd|laptop|desktop|gpu), `impact` (texte **honnête**, jamais de gain de FPS/ping promis), `reboot`, `actions[]`.

## Actions autorisées (déclaratives)
```json
{ "type": "registry", "hive": "HKCU", "path": "Software\\...", "name": "Valeur", "valueType": "REG_DWORD", "value": 0 }
{ "type": "service",  "name": "DiagTrack", "startup": "disabled", "stop": true }
{ "type": "powercfg", "op": "setacvalue", "subgroup": "<GUID>", "setting": "<GUID>", "value": 0 }
{ "type": "powercfg", "op": "activate-scheme", "scheme": "ultimate" }
{ "type": "powercfg", "op": "hibernate", "value": "off" }
```
Sauvegarde / restauration / vérification : l'application lit l'état actuel avant d'appliquer (valeur ou absence), puis relit après application ; la restauration réécrit l'ancienne valeur ou supprime celle qui n'existait pas.

## Règles de sécurité (non contournables, `src/app/safety.js`)
Refus de tout chemin touchant Windows Defender, SmartScreen, pare-feu, Credential/Device Guard, Secure Boot, TPM, BitLocker, Winlogon, EventLog, et des services critiques (WinDefend, mpssvc, BFE, wuauserv, EventLog, RpcSs…).

## État actuel et objectif « 5 000+ »
Le catalogue initial contient **28 entrées réelles et vérifiables** (voir `src/app/seed-catalog.js`). Atteindre 5 000 optimisations réellement distinctes, documentées et non inventées n'est pas réalisable en une fois : le catalogue est conçu pour grandir entrée par entrée (panel `/admin/app/optimizations`), chaque ajout étant validé automatiquement. Les tests (`npm test`) refusent les doublons d'id et d'actions.
