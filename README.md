# SOCCER U13 (3D)

**Gioco di calcio a 9 in 3D per il browser: guida la tua squadra under 13 in un torneo a gironi, con semifinali e finale.**

Gioca qui: https://enzocaravano-gk.github.io/soccer-u13-3d/

È un fork di [Open Clutch XI](https://github.com/chrisguindon/open-clutch-xi) di Christopher Guindon, un gioco di calcio 3D open source (TypeScript e Three.js), adattato alle esigenze di SOCCER U13. Licenza: [EPL-2.0](LICENSE), la stessa del progetto originale.

## Cosa cambia rispetto a Open Clutch XI

- **Calcio a 9**: campo giovanile (72 × 48 m), porte più piccole, moduli 3-2-3 e 3-3-2.
- **4 tempi**: la durata scelta è quella di un tempo (2 minuti all'inizio); il tabellone mostra tempo e minuti rimasti ("2T 1:35"); il calcio d'inizio si alterna tra le squadre.
- **Torneo U13 a 8 squadre**: 2 gironi da 4, semifinali (1ª A – 2ª B, 1ª B – 2ª A) e finale. Resta disponibile anche il torneo a 16.
- **Squadre di club inventate** al posto delle nazionali: la tua (Soccer U13) e 15 avversarie, con maglie e stemmi generati (`scripts/build-crests.mjs`).
- **La mia rosa**: 13 giocatori (9 titolari e 4 in panchina) con nome, numero, ruolo e 6 abilità (velocità, tiro, passaggio, dribbling, difesa, parata). Ogni giocatore ha 60 punti da distribuire, e le abilità contano davvero in partita. Anche le squadre avversarie hanno rose proprie, con forza diversa da club a club.
- **Comandi touch a 3 pulsanti**: TIRA, PASSA (tenuto premuto: cross) e FILTRANTE.
- **Visuale più vicina su telefono e tablet**: lo zoom si adatta allo schermo e si può scegliere in Impostazioni → Gioco → Zoom visuale.
- **Interfaccia in italiano**: menu, partita, torneo, tutorial, impostazioni e comandi.

## Pubblicazione

A ogni aggiornamento di `main` il workflow [Pubblica su GitHub Pages](.github/workflows/pages.yml) esegue i test, compila il gioco e lo pubblica su GitHub Pages. Se un test fallisce, la versione online resta quella precedente. Si può anche avviare a mano dalla scheda Actions di GitHub.

## Sviluppato con assistenti AI

Come il progetto originale, anche questa versione è stata scritta in gran parte con assistenti di programmazione AI, guidati, provati e pubblicati da una persona. Aspettati quindi qualche bug, scelte discutibili o parti da sistemare: se qualcosa sembra strano, probabilmente lo è, e segnalarlo è utile.

## Giocare in locale

Serve [Node.js](https://nodejs.org) 22 o successivo e un browser con WebGL2.

```bash
npm ci
npm run dev        # poi apri http://localhost:5173
npm test           # test di simulazione, regole e torneo
npm run build      # versione statica in dist/
```

## Comandi

- **Tastiera**: WASD o frecce per muoverti, Shift scatto, Spazio passaggio, J tiro, K filtrante, L pallonetto, Esc pausa.
- **Telefono e tablet** (in orizzontale): joystick a sinistra (fino al bordo per lo scatto) e tre pulsanti a destra. **TIRA**: tieni premuto per tirare più forte. **PASSA**: un tocco per passare, tieni premuto per il cross. **FILTRANTE**: passaggio nello spazio. In difesa diventano **CONTRASTO**, **CAMBIA** giocatore e **SCIVOLATA**.
- **Controller**: levetta sinistra e pulsanti, rimappabili nelle impostazioni.

## Crediti

- Gioco originale: **Open Clutch XI** di Christopher Guindon (EPL-2.0). La documentazione tecnica in `docs/` è quella del progetto originale, in inglese.
- Personaggi e animazioni 3D: Quaternius (CC0). Erba: ambientCG (CC0). Suoni: autori di Freesound (CC0). Bandiere: flag-icons (MIT). Carattere: Inter (SIL OFL). Motore: three.js (MIT).
- Squadre, maglie, stemmi, nomi e sponsor sono inventati.

Le licenze complete sono in [NOTICE.md](NOTICE.md) e [docs/governance/third-party-assets.md](docs/governance/third-party-assets.md). Questo progetto non è collegato alla Eclipse Foundation né all'autore del gioco originale.
