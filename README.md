# SirenLoop — Générateur de fréquences & sirène en boucle

Application web mobile-first (PWA) permettant de choisir une ou plusieurs fréquences (20 Hz – 20 kHz) et de les jouer en boucle avec un intervalle réglable en **secondes** ou en **cycles/min**.

## Fonctionnalités

- **Choix multi-fréquences** : 1 à 16 fréquences enchaînées (idéal pour tonalités simples, sirènes 2 tons ou balayages), curseur logarithmique tactile, boutons d'ajustement fin (`-50` à `+50 Hz`), saisie directe et bouton *Écouter*.
- **Intervalle en secondes ou cycles/min** : bascule instantanée avec conversion réciproque affichée en direct (`0.05 s – 300 s` / `0.2 – 1200 cycles/min`), durée active dans le cycle (`5% – 100%`) et choix *Cycle complet* ou *Par fréquence*.
- **Moteur audio Web Audio haute précision** : planification anticipée sans dérive, fondus anti-clic, formes d'onde *Sinus / Triangle / Carré / Scie*, et transition *Nette* ou *Glissée (Sirène)*.
- **Conçu pour téléphone** : barre de contrôle inférieure accessible au pouce, maintien de l'écran allumé (`Wake Lock API`), oscilloscope temps réel et installation PWA hors ligne.

## Tests locaux

```bash
node --test tests/schedule.test.js
```
