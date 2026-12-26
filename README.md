# ScaleShot — SoloShot Carp-Care + ScaleID (Carpfishing)

Questa cartella contiene tutto il necessario per usare, testare e pubblicare **ScaleShot**, l'app multipiattaforma (Android & iPhone) per:
1. **SoloShot Camera**: autoscatto hands-free (Auto-Stabilità, Fischio offline o Timer 5s) con mirino **Pescatore + Carpa intera**, guida vocale italiana, raffica Smart Burst anti-mosso, timer **Carp-Care** e **Modalità Notte rossa antiriflesso**.
2. **ScaleID Biometrico**: riconoscimento individuale delle carpe dal pattern delle squame (fianco SX/DX) direttamente dalla foto ricordo intera, con verifica visiva a linee keypoint e slider confronto rapido.
3. **Archivio Offline & Curva di Crescita**: salvataggio 100% privato sul dispositivo (IndexedDB), storico catture con foto ricordo scaricabili, grafico peso nel tempo e backup JSON.

---

## Contenuto della cartella Google Drive

- **`ScaleShot_Standalone.html`** — App completa in **un solo file** (include le 3 foto test giorno/notte). Scaricalo sul PC o sul telefono e aprilo con Chrome/Safari per testare subito **ScaleID** sulle foto demo o sulle tue foto di carpe.
- **`ScaleShot_PWA_Build.zip`** — Build PWA pronta per essere pubblicata gratis in 30 secondi su **Netlify Drop** (`https://app.netlify.com/drop`), Vercel, GitHub Pages o Firebase Hosting.
  > **Importante per usare la fotocamera live su iPhone e Android:** i browser mobile abilitano la fotocamera (`getUserMedia`) e l'installazione su schermata Home ("Aggiungi a schermata Home") solo quando l'app viene aperta da un indirizzo **HTTPS**. Trascinando la cartella estratta da `ScaleShot_PWA_Build.zip` su Netlify Drop ottieni subito un link HTTPS privato pronto da installare sul telefono!
- **`ScaleShot_Sorgenti.zip`** — Codice sorgente completo (Vite + Vanilla JS/CSS, zero dipendenze pesanti) per modificare o estendere l'app.
- **`Foto_Test_Carpe/`** — Le 3 foto realistiche (mattina vs ricattura notturna della stessa specchi + lineare diversa) usate per validare il motore biometrico.

---

## Test rapido in 30 secondi
1. Scarica e apri **`ScaleShot_Standalone.html`** nel browser.
2. Vai nella scheda **ScaleID** in basso.
3. Premi **Testa Ricattura Notturna**: vedrai il confronto reale tra la foto scattata di notte e l'esemplare in archivio scattato di giorno (`92%` di corrispondenza con le linee verdi sulle squame identiche).
4. Carica 2 tue vecchie foto di carpe dalla galleria per provarlo subito sul tuo archivio personale!
