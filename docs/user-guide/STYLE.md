# User guide style sheet (ASD-STE100 Simplified Technical English, Issue 9)

Every page in docs/user-guide/ obeys these rules. A checker tests each page against them before the guide merges.

## Words
- Use only words from the ASD-STE100 dictionary, in their approved meaning and part of speech, OR technical names
  (things: "access key", "Docker Desktop", "list", "basemap", "Requester Pays") and technical verbs
  (actions specific to the field: "upload", "download", "export", "zoom", "log in").
- Write the UI label exactly as the app shows it, in bold: **+ New list**, **Settings > Credentials**.
- One word, one meaning. Do not use synonyms for the same thing (use "list", not also "collection" or "set").
- Common non-approved words and their STE replacements:
  click/tap/hit -> push (for a button) or select (for an item); choose/pick -> select; enter (data) -> type or write;
  ensure -> make sure; obtain -> get;
  allow -> let; utilize/use -> use; via -> through; approximately -> approximately (approved) / about;
  displays -> shows; launch -> start; terminate/kill -> stop; modify/edit -> change; navigate -> go;
  require -> is necessary / must; additional -> more; appear -> show (or "comes into view");
  should (for advice) -> must (a requirement) or "We recommend that you..."; please -> omit.
- Do not use "-ing" words except in technical names (e.g. "the **Processing** label") and as a modifier
  inside a technical name.

## Sentences
- Procedural sentence (an instruction): 20 words maximum. Descriptive sentence: 25 words maximum.
- One instruction per sentence. Two actions at the same time may share a sentence.
- Instructions use the imperative: "Push **Save**." Write a condition first: "If the test fails, do these steps:".
- Active voice in procedures. Passive voice in descriptions only when the agent is unknown or not important.
- Simple tenses only: present, past, future ("will"). No "would", "could have", "-ing" progressive tenses.
- Use articles (a, an, the) where possible. Do not leave them out to make text short.
- Do not use contractions ("don't" -> "do not").
- Keep noun clusters to 3 words maximum. Divide a longer cluster with "of"/"for" or explain it.

## Paragraphs and pages
- Paragraphs: 6 sentences maximum; one topic per paragraph.
- Procedures are numbered lists, one step per number. A note or warning comes BEFORE the step it applies to.
- Safety words: **WARNING** (risk of data loss or a charge to your account), **CAUTION** (risk of wrong results),
  **NOTE** (useful information). Start each with the instruction, then the reason.
- Each page starts with one sentence that says what the page tells you.
- Headings are short noun phrases or imperatives ("Start the app", "Credentials").
- Write to the user as "you". Do not use "we" except in "We recommend that ...".

## Facts
- Every statement about the app must be true for commit 6dc7566. Read the code or the English UI strings
  (web/src/locales/en/*.json) before you write a statement. Do not describe a feature that does not exist.
- Use the UI text exactly as in web/src/locales/en/*.json.
