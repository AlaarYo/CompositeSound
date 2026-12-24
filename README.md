# CompositeSound

Application musicale de bureau (Electron) connectée à vos recommandations YouTube, conçue pour découvrir, classer et écouter de la musique sans distractions.

## Fonctionnalités principales

- **Filtrage musical intelligent** : sélectionne automatiquement les morceaux, albums, OST et playlists vidéo tout en excluant les Shorts, podcasts, réactions, tutos, vlogs et contenus 100 % IA.
- **Classification par humeurs & styles** : détection automatique de l'ambiance, de l'énergie, de la voix et des genres musicaux à partir du titre et de la tracklist, avec possibilité de surcharge manuelle.
- **Playlists locales & Favoris** : création et réorganisation de playlists internes avec sauvegarde locale et récupération automatique (`.bak`).
- **Téléchargement hors-ligne (MP3)** : gestion d'une bibliothèque hors-ligne avec conversion MP3 haute qualité et métadonnées via `yt-dlp`.
- **Extensions compagnon (Chrome/Edge & Firefox)** : synchronisation automatique et locale de votre session YouTube vers CompositeSound.
- **Suivi d'historique** : remontée d'écoute et progression respectant l'état de connexion de l'utilisateur.
- **Build portable Windows** : génération d'un exécutable portable `.exe` via `electron-builder`.

## Structure du projet

```text
CompositeSound/
├── main.js                      # Processus principal Electron & serveur local 127.0.0.1
├── preload.js                   # Bridge IPC sécurisé pour l'interface principale
├── preload-youtube.js           # Preload pour la vue YouTube intégrée
├── adblock-youtube.js           # Filtrage des publicités YouTube
├── index.html                   # Interface de l'application
├── renderer.js                  # Logique côté rendu
├── styles.css                   # Styles de l'interface
├── src/
│   ├── history-reporter.js      # Suivi et reporting d'historique d'écoute
│   ├── mood-classifier.js       # Analyse et filtrage par ambiance/énergie/genre
│   ├── music-filter.js          # Filtrage et classification du contenu musical
│   ├── offline-manager.js       # Téléchargements MP3 hors-ligne & serveur Range
│   ├── playlists-store.js       # Stockage local des playlists et favoris
│   └── youtube-service.js       # Parsing et interactions avec YouTube
├── browser-extension/           # Extension compagnon Chrome / Edge (MV3)
├── browser-extension-firefox/   # Extension compagnon Firefox (MV3)
└── tests/                       # Suite de tests unitaires (node --test)
```

## Installation et utilisation

### Prérequis

- [Node.js](https://nodejs.org/) (v18+ recommandé)
- npm
- *(Optionnel, pour le mode hors-ligne)* `yt-dlp` placé dans le dossier local `bin/`

### Commandes

```bash
# Installer les dépendances
npm install

# Lancer l'application en développement
npm start

# Exécuter les tests unitaires
npm test

# Générer l'exécutable portable Windows (.exe dans dist-installer/)
npm run build:portable
```

## Synchronisation via l'extension navigateur

Pour connecter votre session YouTube à CompositeSound, consultez le guide correspondant à votre navigateur :

- **Chrome / Edge / Chromium** : [`browser-extension/README-TUTO.md`](browser-extension/README-TUTO.md)
- **Firefox** : [`browser-extension-firefox/README-TUTO.md`](browser-extension-firefox/README-TUTO.md)

## Confidentialité

- **100 % local** : aucune télémétrie ni serveur tiers.
- Les cookies synchronisés par l'extension navigateur ne quittent jamais votre ordinateur : ils sont envoyés uniquement vers `http://127.0.0.1` avec un jeton local.
- Les données personnelles, téléchargements, binaires locaux (`bin/`), sauvegardes (`backups/`) et builds (`dist-installer/`, `releases/`) sont exclus du dépôt via `.gitignore`.

## Licence

Ce projet est distribué sous licence [MIT](LICENSE).
