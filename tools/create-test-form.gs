/**
 * GhostAnswer — Creates a Google test form with every question type.
 *
 * How to use it:
 *  1. Go to https://script.google.com and click "New project".
 *  2. Delete the existing code, paste this whole file and save (Ctrl+S).
 *  3. At the top choose the "createTestForm" function and press "Run".
 *  4. Authorize access (it is your own script: "Advanced" → "Go to project").
 *  5. Open the "Execution log": it has the links to fill in and to edit the form.
 *
 * The form is a quiz: after submitting you see the score of the choice questions.
 */
function createTestForm() {
  const form = FormApp.create('GhostAnswer – Test form');
  form.setDescription(
    'Form for testing the GhostAnswer extension. It contains every Google Forms question type.\n' +
    'Double-click the text of a question to answer only that one, or use "Fill the whole form".'
  );
  form.setIsQuiz(true);
  form.setShuffleQuestions(false);

  const results = [];
  const add = (name, fn) => {
    try {
      fn();
      results.push('OK      ' + name);
    } catch (e) {
      results.push('SKIPPED ' + name + ' (' + e.message + ')');
    }
  };

  // ---------------- Section 1: personal details ----------------
  add('Section header', () =>
    form.addSectionHeaderItem()
      .setTitle('Personal details')
      .setHelpText('Filled in with "About you" from the Options (if missing, they stay empty).'));

  add('Short answer', () =>
    form.addTextItem().setTitle('What is your name?').setRequired(true));

  add('Short answer (email)', () =>
    form.addTextItem()
      .setTitle('What is your email address?')
      .setValidation(FormApp.createTextValidation().requireTextIsEmail().build()));

  // ---------------- Section 2: closed questions ----------------
  add('Page break', () =>
    form.addPageBreakItem().setTitle('Choice questions').setHelpText('Single choice, multiple choice, dropdown.'));

  add('Multiple choice (one answer)', () => {
    const it = form.addMultipleChoiceItem();
    it.setTitle('What is the capital of Australia?')
      .setChoices([
        it.createChoice('Sydney', false),
        it.createChoice('Canberra', true),
        it.createChoice('Melbourne', false),
        it.createChoice('Perth', false)
      ])
      .setPoints(1)
      .setRequired(true);
  });

  add('Multiple choice with "Other"', () => {
    const it = form.addMultipleChoiceItem();
    it.setTitle('Who painted the Mona Lisa?')
      .setHelpText('The right answer is not among the options: it must be written in "Other".')
      .setChoices([it.createChoice('Michelangelo'), it.createChoice('Raphael'), it.createChoice('Caravaggio')])
      .showOtherOption(true);
  });

  add('Checkboxes (several answers)', () => {
    const it = form.addCheckboxItem();
    it.setTitle('Which of these are prime numbers?')
      .setChoices([
        it.createChoice('2', true),
        it.createChoice('4', false),
        it.createChoice('7', true),
        it.createChoice('9', false),
        it.createChoice('11', true)
      ])
      .setPoints(2);
  });

  add('Checkboxes (planets)', () => {
    const it = form.addCheckboxItem();
    it.setTitle('Which of these are planets of the Solar System?')
      .setChoices([
        it.createChoice('Mars', true),
        it.createChoice('Pluto', false),
        it.createChoice('Venus', true),
        it.createChoice('Moon', false),
        it.createChoice('Jupiter', true)
      ])
      .setPoints(2);
  });

  add('Dropdown', () => {
    const it = form.addListItem();
    it.setTitle('In what year did the Berlin Wall fall?')
      .setChoices([
        it.createChoice('1985', false),
        it.createChoice('1989', true),
        it.createChoice('1991', false),
        it.createChoice('1995', false)
      ])
      .setPoints(1);
  });

  // ---------------- Section 3: scales and grids ----------------
  add('Page break', () =>
    form.addPageBreakItem().setTitle('Scales and grids'));

  add('Linear scale', () =>
    form.addScaleItem()
      .setTitle('From 1 to 10, how many planets are there in the Solar System?')
      .setBounds(1, 10)
      .setLabels('Few', 'Many'));

  add('Rating (stars)', () =>
    form.addRatingItem()
      .setTitle('How many stars would you give this test form?')
      .setRatingScaleLevel(5)
      .setRatingIcon(FormApp.RatingIconType.STAR));

  add('Multiple choice grid', () =>
    form.addGridItem()
      .setTitle('Match each country with its capital')
      .setRows(['France', 'Spain', 'Germany'])
      .setColumns(['Berlin', 'Madrid', 'Paris']));

  add('Checkbox grid', () =>
    form.addCheckboxGridItem()
      .setTitle('Which colours are in the flag of each country?')
      .setRows(['Italy', 'Japan', 'Germany'])
      .setColumns(['Red', 'White', 'Green', 'Black', 'Yellow']));

  // ---------------- Section 4: dates, times, text and images ----------------
  add('Page break', () =>
    form.addPageBreakItem().setTitle('Dates, times, open answers and images'));

  add('Date (with year)', () =>
    form.addDateItem().setTitle('On what day was the United States Declaration of Independence signed?').setIncludesYear(true));

  add('Date (without year)', () =>
    form.addDateItem().setTitle('On what day is Christmas celebrated?').setIncludesYear(false));

  add('Date and time', () =>
    form.addDateTimeItem().setTitle('When did the Apollo 11 Moon landing happen (date and time UTC)?').setIncludesYear(true));

  add('Time', () =>
    form.addTimeItem().setTitle('At what time does a meeting scheduled for "half past three in the afternoon" start?'));

  add('Duration', () =>
    form.addDurationItem().setTitle('How long are the two regular halves of a football (soccer) match, half-time excluded?'));

  add('Short answer (number)', () =>
    form.addTextItem()
      .setTitle('What is 12 × 8?')
      .setValidation(FormApp.createTextValidation().requireNumber().build()));

  add('Paragraph', () =>
    form.addParagraphTextItem().setTitle('Explain in two or three sentences what photosynthesis is.'));

  // Image in a separate block + a question about it (checks that the image reaches Gemini)
  add('Image + question about the image', () => {
    const url = 'https://upload.wikimedia.org/wikipedia/commons/thumb/0/03/Flag_of_Italy.svg/320px-Flag_of_Italy.svg.png';
    const blob = UrlFetchApp.fetch(url, { headers: { 'User-Agent': 'GhostAnswerTest/1.0 (Apps Script)' } }).getBlob();
    form.addImageItem().setTitle('Look at this flag').setImage(blob);
    const it = form.addMultipleChoiceItem();
    it.setTitle('Which country does the flag in the image above belong to?')
      .setChoices([
        it.createChoice('Ireland', false),
        it.createChoice('Italy', true),
        it.createChoice('Mexico', false),
        it.createChoice('France', false)
      ])
      .setPoints(1);
  });

  // ---------------- Result ----------------
  Logger.log('Questions created:\n' + results.join('\n'));
  Logger.log('➜ Link to FILL IN the form (use it to try GhostAnswer):\n' + form.getPublishedUrl());
  Logger.log('➜ Link to EDIT the form:\n' + form.getEditUrl());
}
