/**
 * GhostAnswer — Crea un modulo Google di prova con tutti i tipi di domanda.
 *
 * Come si usa:
 *  1. Vai su https://script.google.com e clicca "Nuovo progetto".
 *  2. Cancella il codice presente, incolla tutto questo file e salva (Ctrl+S).
 *  3. In alto scegli la funzione "creaModuloDiProva" e premi "Esegui".
 *  4. Autorizza l'accesso (è il tuo script: "Avanzate" → "Vai al progetto").
 *  5. Apri "Log di esecuzione": trovi i link per compilare e modificare il modulo.
 *
 * Il modulo è un quiz: dopo l'invio vedi il punteggio delle domande a scelta.
 */
function creaModuloDiProva() {
  const form = FormApp.create('GhostAnswer – Modulo di prova');
  form.setDescription(
    'Modulo per testare l\'estensione GhostAnswer. Contiene tutti i tipi di domanda di Google Moduli.\n' +
    'Doppio clic sul testo di una domanda per rispondere solo a quella, oppure usa "Compila tutto il modulo".'
  );
  form.setIsQuiz(true);
  form.setShuffleQuestions(false);

  const esito = [];
  const aggiungi = (nome, fn) => {
    try {
      fn();
      esito.push('OK   ' + nome);
    } catch (e) {
      esito.push('SALTATA ' + nome + ' (' + e.message + ')');
    }
  };

  // ---------------- Sezione 1: dati personali ----------------
  aggiungi('Intestazione sezione', () =>
    form.addSectionHeaderItem()
      .setTitle('Dati personali')
      .setHelpText('Vengono compilati con le "Informazioni su di te" delle Opzioni (se mancano, restano vuoti).'));

  aggiungi('Risposta breve', () =>
    form.addTextItem().setTitle('Come ti chiami?').setRequired(true));

  aggiungi('Risposta breve (email)', () =>
    form.addTextItem()
      .setTitle('Qual è il tuo indirizzo email?')
      .setValidation(FormApp.createTextValidation().requireTextIsEmail().build()));

  // ---------------- Sezione 2: domande a risposta chiusa ----------------
  aggiungi('Interruzione di pagina', () =>
    form.addPageBreakItem().setTitle('Domande a crocette').setHelpText('Scelta singola, scelta multipla, menu a tendina.'));

  aggiungi('Scelta multipla (una risposta)', () => {
    const it = form.addMultipleChoiceItem();
    it.setTitle('Qual è la capitale dell\'Australia?')
      .setChoices([
        it.createChoice('Sydney', false),
        it.createChoice('Canberra', true),
        it.createChoice('Melbourne', false),
        it.createChoice('Perth', false)
      ])
      .setPoints(1)
      .setRequired(true);
  });

  aggiungi('Scelta multipla con "Altro"', () => {
    const it = form.addMultipleChoiceItem();
    it.setTitle('Chi ha dipinto la Gioconda?')
      .setHelpText('La risposta giusta non è tra le opzioni: va scritta in "Altro".')
      .setChoices([it.createChoice('Michelangelo'), it.createChoice('Raffaello'), it.createChoice('Caravaggio')])
      .showOtherOption(true);
  });

  aggiungi('Caselle di controllo (più risposte)', () => {
    const it = form.addCheckboxItem();
    it.setTitle('Quali di questi sono numeri primi?')
      .setChoices([
        it.createChoice('2', true),
        it.createChoice('4', false),
        it.createChoice('7', true),
        it.createChoice('9', false),
        it.createChoice('11', true)
      ])
      .setPoints(2);
  });

  aggiungi('Caselle di controllo (pianeti)', () => {
    const it = form.addCheckboxItem();
    it.setTitle('Quali di questi sono pianeti del Sistema Solare?')
      .setChoices([
        it.createChoice('Marte', true),
        it.createChoice('Plutone', false),
        it.createChoice('Venere', true),
        it.createChoice('Luna', false),
        it.createChoice('Giove', true)
      ])
      .setPoints(2);
  });

  aggiungi('Menu a tendina', () => {
    const it = form.addListItem();
    it.setTitle('In che anno è caduto il Muro di Berlino?')
      .setChoices([
        it.createChoice('1985', false),
        it.createChoice('1989', true),
        it.createChoice('1991', false),
        it.createChoice('1995', false)
      ])
      .setPoints(1);
  });

  // ---------------- Sezione 3: scale e griglie ----------------
  aggiungi('Interruzione di pagina', () =>
    form.addPageBreakItem().setTitle('Scale e griglie'));

  aggiungi('Scala lineare', () =>
    form.addScaleItem()
      .setTitle('Da 1 a 10, quanti sono i pianeti del Sistema Solare?')
      .setBounds(1, 10)
      .setLabels('Pochi', 'Tanti'));

  aggiungi('Valutazione (stelle)', () =>
    form.addRatingItem()
      .setTitle('Quante stelle daresti a questo modulo di prova?')
      .setRatingScaleLevel(5)
      .setRatingIcon(FormApp.RatingIconType.STAR));

  aggiungi('Griglia a scelta multipla', () =>
    form.addGridItem()
      .setTitle('Abbina ogni paese alla sua capitale')
      .setRows(['Francia', 'Spagna', 'Germania'])
      .setColumns(['Berlino', 'Madrid', 'Parigi']));

  aggiungi('Griglia con caselle di controllo', () =>
    form.addCheckboxGridItem()
      .setTitle('Quali colori ci sono nella bandiera di ogni paese?')
      .setRows(['Italia', 'Giappone', 'Germania'])
      .setColumns(['Rosso', 'Bianco', 'Verde', 'Nero', 'Giallo']));

  // ---------------- Sezione 4: date, ore, testo e immagini ----------------
  aggiungi('Interruzione di pagina', () =>
    form.addPageBreakItem().setTitle('Date, ore, risposte aperte e immagini'));

  aggiungi('Data (con anno)', () =>
    form.addDateItem().setTitle('In che giorno è stata firmata la Dichiarazione d\'indipendenza degli Stati Uniti?').setIncludesYear(true));

  aggiungi('Data (senza anno)', () =>
    form.addDateItem().setTitle('In che giorno si festeggia Natale?').setIncludesYear(false));

  aggiungi('Data e ora', () =>
    form.addDateTimeItem().setTitle('Quando è avvenuto l\'allunaggio dell\'Apollo 11 (data e ora UTC)?').setIncludesYear(true));

  aggiungi('Ora', () =>
    form.addTimeItem().setTitle('A che ora inizia il telegiornale delle 20?'));

  aggiungi('Durata', () =>
    form.addDurationItem().setTitle('Quanto durano i due tempi regolamentari di una partita di calcio (intervallo escluso)?'));

  aggiungi('Risposta breve (numero)', () =>
    form.addTextItem()
      .setTitle('Quanto fa 12 × 8?')
      .setValidation(FormApp.createTextValidation().requireNumber().build()));

  aggiungi('Paragrafo', () =>
    form.addParagraphTextItem().setTitle('Spiega in due o tre frasi che cos\'è la fotosintesi.'));

  // Immagine in un blocco separato + domanda che ne parla (verifica che l'immagine arrivi a Gemini)
  aggiungi('Immagine + domanda sull\'immagine', () => {
    const url = 'https://upload.wikimedia.org/wikipedia/commons/thumb/0/03/Flag_of_Italy.svg/320px-Flag_of_Italy.svg.png';
    const blob = UrlFetchApp.fetch(url, { headers: { 'User-Agent': 'GhostAnswerTest/1.0 (Apps Script)' } }).getBlob();
    form.addImageItem().setTitle('Osserva questa bandiera').setImage(blob);
    const it = form.addMultipleChoiceItem();
    it.setTitle('Di quale paese è la bandiera nell\'immagine qui sopra?')
      .setChoices([
        it.createChoice('Irlanda', false),
        it.createChoice('Italia', true),
        it.createChoice('Messico', false),
        it.createChoice('Francia', false)
      ])
      .setPoints(1);
  });

  // ---------------- Risultato ----------------
  Logger.log('Domande create:\n' + esito.join('\n'));
  Logger.log('➜ Link per COMPILARE il modulo (usalo per provare GhostAnswer):\n' + form.getPublishedUrl());
  Logger.log('➜ Link per MODIFICARE il modulo:\n' + form.getEditUrl());
}
