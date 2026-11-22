# Tutoriel — Extension CompositeSound Sync (Chrome / Edge / Brave)

Cette extension maintient automatiquement votre session YouTube à jour dans **CompositeSound**, de façon 100 % locale et discrète.

## Installation (1 minute)

1. Ouvrez votre navigateur et tapez dans la barre d'adresse :
   - **Chrome** : `chrome://extensions/`
   - **Edge** : `edge://extensions/`
   - **Brave** : `brave://extensions/`
2. Activez le **Mode développeur** (interrupteur en haut à droite).
3. Cliquez sur **Charger l'extension non empaquetée** (*Load unpacked*).
4. Sélectionnez ce dossier : `browser-extension`.
5. Épinglez l'icône **CompositeSound Sync** dans votre barre d'outils pour voir le badge `✓`.

## Configuration (une seule fois)

1. Vérifiez que vous êtes connecté sur [youtube.com](https://www.youtube.com/).
2. Lancez **CompositeSound**, ouvrez l'écran de connexion et copiez votre **jeton local**.
3. Cliquez sur l'icône **CompositeSound Sync**, collez le jeton dans **Jeton local CompositeSound**, puis cliquez sur **Synchroniser maintenant**.

## Comment fonctionne l'automatisation

- **Au lancement de CompositeSound** : l'extension vérifie toutes les minutes si l'application locale vient de démarrer (ou si sa session a expiré) et synchronise immédiatement vos cookies.
- **Quand vous utilisez YouTube** : dès que Google renouvelle un cookie d'authentification (`cookies.onChanged`), l'extension pousse les cookies frais vers CompositeSound après 3 secondes (sans doublon).
- **Sans aucun onglet caché** : le rafraîchissement utilise une requête silencieuse `youtube.com/generate_204` en arrière-plan (0 clignotement, 0 RAM).
- **100 % local** : vos cookies sont uniquement envoyés vers `http://127.0.0.1:39282` (votre ordinateur) avec votre jeton secret.
