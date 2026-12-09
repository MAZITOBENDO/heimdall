# HEIMDALL — caméras en direct

Le mur affiche des directs YouTube. Regarder une vidéo intégrée ne coûte rien et n'a pas de limite ;
seule la **recherche** de directs est limitée par Google (quota quotidien par clé).

Ici, c'est un **robot gratuit** (GitHub Actions) qui fait les recherches à la place des visiteurs :

- toutes les heures, il revérifie que chaque direct tourne encore (presque gratuit) ;
- il ne relance une recherche que lorsqu'elle a plus de 20 h ou qu'il ne reste presque plus de directs ;
- il écrit la liste dans `lives.json`, que la page lit. Les visiteurs n'ont besoin d'aucune clé.

Si le quota du jour est épuisé, le robot s'arrête et garde la liste précédente : le mur continue de tourner.

## Mise en place (une fois, ~10 minutes)

1. **Créer le dépôt** — sur github.com : *New repository*, nom `heimdall`, **Public**, *Create*.
2. **Envoyer les fichiers** — *Add file › Upload files* : glisser `index.html`, `README.md` et le dossier `tools`.
   Puis *Add file › Create new file*, nommer le fichier `.github/workflows/lives.yml`
   et y coller le contenu du fichier `lives.yml` fourni. *Commit changes*.
3. **Donner la clé au robot** — *Settings › Secrets and variables › Actions › New repository secret* :
   nom `YT_API_KEY`, valeur = votre clé API YouTube.
   Dans Google Cloud, la clé du robot ne doit **pas** être limitée à un site web
   (restriction « Sites web ») : limitez-la seulement à « YouTube Data API v3 ».
4. **Lancer le robot** — onglet *Actions* › *Directs HEIMDALL* › *Run workflow*.
   Au bout d'une minute, `lives.json` apparaît dans le dépôt. Ensuite il tourne seul toutes les heures.
5. **Mettre le site en ligne** — *Settings › Pages* › Source : *Deploy from a branch*, branche `main`, dossier `/ (root)`.
   Le site est à l'adresse `https://VOTRE-NOM.github.io/heimdall/` et se met à jour tout seul.
   (Ou, sur Netlify : *Add new site › Import an existing project › GitHub* et choisir ce dépôt.)

## Coût en quota (gratuit : 10 000 unités par jour)

- Une recherche : 100 unités. Le mur en compte 57 (24 villes + 33 filtres), refaites une fois par jour au plus.
- Vérification de tous les directs : environ 1 unité pour 50 vidéos, soit ~30 unités par heure.

Pour ajouter un filtre ou une ville, modifiez `FILTERS`, `CAMS` et `LIVE` dans `index.html` :
le robot les lit directement.
