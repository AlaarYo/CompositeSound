# Tutoriel — Extension CompositeSound Sync (Firefox)

Cette extension maintient automatiquement votre session YouTube Firefox à jour dans **CompositeSound**, de façon 100 % locale et discrète.

## Installation rapide (test immédiat)

1. Dans Firefox, ouvrez `about:debugging#/runtime/this-firefox`.
2. Cliquez sur **Charger un module complémentaire temporaire...**.
3. Sélectionnez le fichier `manifest.json` dans ce dossier (`browser-extension-firefox`).
4. Ouvrez `about:addons` &rarr; **CompositeSound Sync** &rarr; onglet **Permissions** et vérifiez que l'accès aux données pour `youtube.com` et `127.0.0.1` est bien activé.

> **Astuce installation permanente sur Firefox :** Firefox Standard décharge les modules temporaires à sa fermeture. Pour qu'elle reste installée définitivement, vous pouvez soit utiliser **Firefox Developer Edition / ESR** (`xpinstall.signatures.required = false` dans `about:config`), soit signer gratuitement le `.zip` en mode *non listé (self-distributed)* sur [addons.mozilla.org](https://addons.mozilla.org/developers/).

## Configuration (une seule fois)

1. Vérifiez que vous êtes connecté sur [youtube.com](https://www.youtube.com/) dans Firefox.
2. Lancez **CompositeSound**, ouvrez l'écran de connexion et copiez votre **jeton local**.
3. Cliquez sur l'icône **CompositeSound Sync**, collez le jeton dans **Jeton local CompositeSound**, puis cliquez sur **Synchroniser maintenant**.

## Comment fonctionne l'automatisation

- **Au lancement de CompositeSound** : l'extension ping `/api/health` sur `127.0.0.1` toutes les minutes ; dès que CompositeSound démarre (ou si sa session expire), elle synchronise automatiquement vos cookies.
- **Dès que vous visitez YouTube** : `cookies.onChanged` détecte en temps réel tout renouvellement de cookie d'authentification et envoie les cookies frais après 3 s (avec hash anti-doublon).
- **Sans aucun onglet caché** : le rafraîchissement de session passe par un appel léger `youtube.com/generate_204` en arrière-plan (0 clignotement, 0 RAM).
- **100 % local** : les cookies ne sortent jamais de votre PC (`http://127.0.0.1:39282` uniquement, protégé par votre jeton).
