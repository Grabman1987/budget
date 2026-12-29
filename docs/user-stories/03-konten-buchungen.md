# User-Stories – Konten und Buchungen

Bereich: Konten (`/konten`, `/konten/$id`), Alle Buchungen (`/konten/buchungen`), Prüfen (`/konten/pruefen`), Zuordnungsregeln (Einstellungen). Status und Verweise wie in `docs/USER-STORIES.md`.

### K-01 – Konten nach Gruppen sehen und sortieren
- **Story:** Als Nutzer möchte ich meine Konten nach Gruppen (Budget-Konten, Kreditkarten, Kredite, Investments) sehen und die Reihenfolge ziehen, damit die Übersicht und die Seitenleiste meine eigene Ordnung zeigen und Schulden nicht mit Guthaben vermischt werden.
- **Ausgangslage:** Ich öffne die App oder lege ein neues Konto an.
- **Ablauf:**
  1. Ich öffne „Konten“ (`/konten`). Die Gruppen stehen in fester Reihenfolge, je Konto Saldo und Prüfstand.
  2. Ich tippe „Konto anlegen“, fülle Name, Typ, Anfangssaldo mit Datum und speichere.
  3. Ich tippe „Reihenfolge ändern“ in den Kontenaktionen.
  4. Ich ziehe ein Konto an die neue Stelle (oder verschiebe es mit den Pfeiltasten) und beende die Bearbeitung.
  5. Die App meldet „Reihenfolge der Konten gespeichert.“ und zeigt sie auch in der Seitenleiste.
- **Ergebnis:** Die Reihenfolge ist gespeichert und gilt auf allen Geräten.
- **Abnahmekriterien:**
  1. Gruppen stehen in fester Reihenfolge; Konten sind innerhalb der Gruppe per Ziehen sortierbar.
  2. Schulden erscheinen als Schulden (Minus, eigene Gruppe).
  3. Ein geschlossenes Konto bleibt über „Geschlossene Konten“ erreichbar und verschwindet nicht.
  4. Schlägt das Speichern fehl, springt die Reihenfolge zurück und eine Meldung erscheint.
- **Status:** live — **Verweis:** Y01

### K-02 – Kontoregister direkt bearbeiten
- **Story:** Als Nutzer möchte ich im Kontoregister und in „Alle Buchungen“ Datum, Betrag, Kategorie und Empfänger direkt in der Zeile ändern, damit ich Buchungen schnell pflege, ohne jedes Mal einen Dialog zu öffnen.
- **Ausgangslage:** Ich sehe in einem Konto oder in „Alle Buchungen“ einen falschen Betrag, ein falsches Datum, eine falsche Kategorie oder einen falschen Empfänger.
- **Ablauf:**
  1. Ich öffne ein Konto unter „Konten“ und scrolle zur Tabelle „Buchungen“.
  2. Ich tippe auf Datum, Betrag oder Kategorie einer Zeile oder auf den Stift neben dem Empfänger; das Feld wird editierbar. Der Empfängername öffnet weiterhin den vollständigen Buchungsdialog.
  3. Ich tippe den neuen Wert bzw. wähle einen vorhandenen Empfänger und bestätige mit Enter oder verlasse das Feld (Escape verwirft). Eine Kategorie wird bei der Auswahl sofort gespeichert.
  4. Die App speichert und aktualisiert Saldo und Zeile; Status (vorgemerkt/bestätigt/geprüft) und Markierungen bleiben sichtbar.
  5. Über „Status“ filtere ich nach vorgemerkt oder bestätigt.
  6. I recognize the same status glyph and colour when selecting, hovering or opening a booking.
- **Ergebnis:** Die Buchung ist geändert; Saldo, Plan und Heute folgen.
- **Abnahmekriterien:**
  1. Die Inline-Änderung wirkt sofort in der Zeile und im Saldo.
  2. Statussymbole und Markierungen sind sichtbar. The confirmed double tick always uses green `--good`; the reconciled lock uses `--ink` (dark blue in light mode, white in dark mode). These roles persist on hover, selected and tinted rows, in capture, review and phone lists. Icons and accessible labels supplement colour; icons reach WCAG AA non-text contrast (3:1). Pending stays unchanged.
  3. Eine geprüfte (gesperrte) Buchung lässt sich nicht still überschreiben; die App erklärt die Sperre.
  4. Ein ungültiger Betrag wird abgelehnt, der alte Wert bleibt.
  5. Auf dem Handy lässt sich die Zeile antippen und bearbeiten.
  6. Kategorie und Empfänger sind bei Splitbuchungen und Umbuchungen nicht inline änderbar; ein Hinweis erklärt den Dialogweg. Geprüfte Buchungen bleiben durch die bestehende Freigabe geschützt.
  7. Jede Änderung ist protokolliert und rückgängig machbar. Eine Empfängeränderung übernimmt keine Standardkategorie und ändert weder Betrag noch Saldo.
- **Status:** live (Stand 26.11.2026: alle verknüpften Issues erledigt; Nutzerabnahme offen) — **Verweis:** Y02, #1098, #1190

- **Ergänzung Konten außerhalb des Budgets (F26):** live (Nutzerabnahme offen). Eine Buchung auf einem Konto außerhalb des Budgets braucht keine Kategorie. Statt der Warnung „ohne Kategorie“ steht dort die Einnahmeart, sonst „Investment“ (Anlagekonto) oder „Außerhalb des Budgets“; das gilt auch für geplante Zahlungen und aufgeteilte Buchungen. Eine gesetzte Kategorie bleibt sichtbar. Der Filter „ohne Kategorie“ zeigt nur Budgetkonten, für die sich nichts ändert.

### K-03 – Saldenverlauf mit Vorschau
- **Story:** Als Nutzer möchte ich in einem Konto den Saldoverlauf mit Vorschau auf Geplantes sehen, damit ich künftige Kontostände abschätze und merke, wenn ein Limit berührt wird.
- **Ausgangslage:** Ich will wissen, wie sich ein Konto in den nächsten Wochen entwickelt.
- **Ablauf:**
  1. Ich öffne ein Konto unter „Konten“; oben steht „Saldoverlauf“.
  2. Ich wähle über „Saldoverlauf Zeitraum“ bzw. „Kontovorschau Zeitraum“ die Dauer (0 bis 365 Tage).
  3. Ich fahre mit dem Fadenkreuz über die Kurve und lese Datum und Saldo.
  4. Ich öffne „Werte als Tabelle“ für die Tageswerte.
- **Ergebnis:** Nur Anzeige. Geplante und wiederkehrende Beträge sind als Vorschau eingerechnet.
- **Abnahmekriterien:**
  1. Der Verlauf ist von 0 bis 365 Tagen wählbar.
  2. Limit (Dispolimit/Kreditrahmen) und Fadenkreuz sind sichtbar.
  3. Bei 0 Tagen gibt es keine Vorschau, nur den Ist-Verlauf.
  4. Fehlen Zuordnungen, steht „Teilprognose · fehlende Konto-Zuordnung“ statt einer scheinbar vollständigen Kurve.
  5. (#1499) Über dem Verlauf steht eine Warnung mit Datum und Betrag, sobald das Konto das Dispolimit unterschreitet (ohne Limit: null). Bleibt es im Dispo, nennt eine ruhige Zeile den tiefsten Stand. Das gilt auch für das Verrechnungskonto eines Brokers.
- **Status:** live — **Verweis:** Y02

### K-04 – Einnahmen und Ausgaben erfassen
- **Story:** Als Nutzer möchte ich Einnahmen und Ausgaben schnell erfassen, damit Bargeld sofort als bestätigt gilt und Kontostände, Plan und Heute stimmen.
- **Ausgangslage:** Ich habe Bargeld ausgegeben oder eine Zahlung ist noch nicht auf dem Konto.
- **Ablauf:**
  1. Ich tippe in „Alle Buchungen“ auf „Buchung erfassen“ (oder den Plus-Knopf).
  2. Ich wähle „Art der Buchung“ (Ausgabe, Einnahme, Umbuchung), „Konto“, „Datum“ und „Betrag“.
     Das Datum bleibt vollständig als TT.MM.JJJJ lesbar; bei schmalem Dialog stehen Datum und Konto untereinander.
  3. Ich wähle „Empfänger“ (Suchen oder neu anlegen) und Kategorie; optional „Projekt“, Notiz, „Belege“.
     Fehlt die Kategorie, wähle ich „Neue Kategorie …“, fülle Name und Gruppe im bestehenden Formular aus und speichere. Die Kategorie wird ausgewählt; der Buchungsentwurf bleibt erhalten.
     A category can be clicked, selected with the keyboard, or entered as a unique full label. Blur and save accept a unique case-insensitive match. Typing clears the stored selection; unmatched or ambiguous text stays visible, is marked invalid after blur and blocks saving. Leaving the field empty clears the selection. Without a valid selection, unresolved search text blocks saving. A newly created category replaces the search text with its selected label.
     Under “Bezahlt für”, I add a contact share. First use starts in “Betrag” mode with an empty amount; subsequent new shares use the last unit (% or Betrag) chosen on this device.
  4. Bei einem Bargeld-Konto steht „Bargeldbuchungen sind sofort bestätigt“, sonst startet die Buchung „Vorgemerkt“.
  5. Optional wähle ich bei „Wiederholen“ Wöchentlich, Monatlich, Vierteljährlich oder Jährlich; die App legt eine wiederkehrende Zahlung an.
  6. Ich tippe „Buchung speichern“.
     After "Speichern und neu", the next booking keeps only the date, booking mode and explicit register account context. Payee, category, project, income type, transfer destination and all other booking details are cleared; outside a register the account is empty too. Changing the payee replaces both from the latest booking, or clears both without history; while history is pending both automatic fields are empty. Automatic category suggestions follow the new payee's latest booking; no history or a latest split booking leaves an untouched category empty. The register account and explicit choices made in this form remain authoritative.
- **Ergebnis:** Die Buchung steht im Konto und in „Alle Buchungen“; mit „Wiederholen“ zusätzlich in Plan › Wiederkehrende Zahlungen.
- **Abnahmekriterien:**
  1. Eine neue Bankbuchung startet „vorgemerkt“, eine Bargeldbuchung „bestätigt“.
  2. „Wiederholen“ legt Buchung und Plan gemeinsam an (alles oder nichts).
  3. Ohne Konto meldet das Formular „Bitte ein verfügbares Konto wählen.“
  4. Das × (und Esc) schließt den Dialog sofort und verwirft die Eingaben, ohne Rückfrage (#1324). Unten steht links „Verwerfen“ (wie ×), rechts „Speichern und neu“ und ganz rechts das blaue „Speichern“. Nur eine abgelehnte wartende Bearbeitung verlangt weiter ihr ausdrückliches Verwerfen.
  5. Die Buchung ist über „Rückgängig“ bzw. „Buchung löschen?“ wieder entfernbar.
  6. Neue Kategorien lassen sich auch bei der Inline-Kategorieänderung und beim Bearbeiten unter Prüfen anlegen und auswählen. Doppelte Namen zeigen „Dieser Name wird schon verwendet.“; Abbrechen erhält den Entwurf und gibt den Fokus zurück.
  7. Die Kategorieanlage ist separat rückgängig machbar, solange die Kategorie unbenutzt ist. Erst das explizite Speichern der Buchung ordnet ihr Geld zu.
  8. Displayed and saved categories agree for typed, clicked and keyboard selection, including after "Speichern und neu". Unmatched or ambiguous search text stays visible, is marked invalid and blocks saving; deliberate clearing removes it. A unique full label is accepted on blur and save.
  9. A payee change preserves the register account and explicit choices made in this form. Automatic account/category defaults are replaced together or cleared without history. Explicit category choices remain intact. Delayed responses from the previous draft are ignored.
  10. Fehlermeldungen zur Buchung erscheinen nach einem Speicherversuch; ungültiger Kategoriesuchtext wird nach Verlassen des Feldes erklärt. Ein frisches Formular zeigt keine Kategoriepflicht-Meldung während der Eingabe.
  11. Das Datum wird beim Erfassen und Bearbeiten von Ausgabe, Einnahme und Umbuchung in beiden Themes vollständig angezeigt, auch bei 390 px. Der Dialog hat keinen horizontalen Überlauf; Datumswert und Tastaturreihenfolge bleiben erhalten.
  12. The share unit survives closing and reloading on this device. Only the unit is remembered: new percentage shares start at 50 %, amount shares empty. Existing shares and saved bookings remain unchanged. Editing still works when device storage is blocked.
- **Status:** live (Stand 26.11.2026: alle verknüpften Issues erledigt; Nutzerabnahme offen) — **Verweis:** Y03, #1104, #1145; Layout #1142 (Kategorie-Vorschlagschips entfernt, Kategorie nur über das Suchfeld bzw. Empfänger-Vorbelegung)

  Share-mode slice and layout slices of #1146 implemented; PR review/CI and live acceptance pending. The desktop dialog has a fixed height, so Abbrechen, Speichern und neu and Speichern keep their position while shares or splits expand and only the body scrolls. Save and new and adding a split keep the body's scroll position. The list „Gespeicherte Änderungen“ no longer exists (#1200); a short confirmation never shifts the register.

### K-05a – Splitbuchung
- **Story:** Als Nutzer möchte ich eine Buchung auf mehrere Kategorien aufteilen, damit ein Einkauf mit gemischtem Inhalt in den richtigen Envelopes landet.
- **Ausgangslage:** Ein Beleg enthält Lebensmittel und Haushaltswaren.
- **Ablauf:**
  1. Ich öffne „Buchung erfassen“ oder bearbeite eine Buchung.
  2. Ich tippe „Kategorie hinzufügen“ und erhalte eine zweite Zeile (Betrag · Kategorie · Teilen).
  3. Ich verteile den Betrag; „Zu verteilen“ zeigt den Rest.
  4. Optional markiere ich eine Zeile mit „Für Kontakt auslegen“ oder „Rückzahlung von Kontakt“.
  5. Ich speichere, sobald der Rest 0,00 € ist.
- **Ergebnis:** Die Buchung hat mehrere Teilbuchungen; jede wirkt auf ihren Envelope.
- **Abnahmekriterien:**
  1. Speichern ist gesperrt, bis die Summe aufgeht („Speichern geht erst, wenn der Rest 0,00 € ist.“).
  2. Eine Zeile lässt sich mit „Entfernen“ löschen.
  3. Negative Teilbeträge bei Ausgaben werden korrekt abgebildet.
  4. Plan zeigt die Aktivität je Kategorie.
- **Status:** live — **Verweis:** Y04

### K-05b – Kontoumbuchung
- **Story:** Als Nutzer möchte ich Geld zwischen eigenen Konten umbuchen, damit weder Einnahme noch Ausgabe entsteht und beide Salden stimmen.
- **Ausgangslage:** Ich überweise vom Girokonto aufs Sparkonto oder hebe Bargeld ab.
- **Ablauf:**
  1. Ich tippe „Buchung erfassen“ und wähle „Umbuchung“.
  2. Ich wähle „Von Konto“ und „Konto“ (Ziel), Datum und Betrag.
  3. Ich speichere. Die App legt beide Seiten als eine Umbuchung an.
  4. Beim Löschen warnt die App: „Diese Umbuchung wird mit allen verbundenen Seiten gelöscht.“
- **Ergebnis:** Beide Konten ändern sich um denselben Betrag; die Umbuchung hat keine Kategorie und zählt nicht als Ausgabe.
- **Abnahmekriterien:**
  1. Beide Salden ändern sich gleichzeitig.
  2. Gleiches Konto als Quelle und Ziel ist nicht möglich.
  3. Löschen entfernt beide Seiten.
  4. Der Plan zeigt keine Aktivität für die Umbuchung.
  5. New cash withdrawals and deposits between cash and checking or savings start with a confirmed cash leg and a pending bank leg. Cash status is fixed at capture. The bank leg requires an explicit choice to start confirmed.
  6. One Undo removes both legs. Creating or undoing the transfer preserves the status of existing bookings, net worth and “Zu verteilen” for transfers within the budget.
- **Status:** live — **Verweis:** Y04, #499, #585

### K-05c – Sammelaktion auf mehrere Buchungen
- **Story:** Als Nutzer möchte ich mehrere Buchungen auf einmal ändern, damit ich z. B. 20 Zeilen in einem Schritt kategorisiere statt einzeln.
- **Ausgangslage:** Mehrere Buchungen brauchen dieselbe Kategorie, denselben Status oder Empfänger.
- **Ablauf:**
  1. Ich öffne „Alle Buchungen“ und tippe „Auswählen“.
  2. Ich hake die Zeilen an (höchstens 500).
  3. In der Leiste „Sammeländerung“ wähle ich „Kategorie“, „Status“, „Projekt“, „Datum ändern“, „Empfänger ändern“ oder „Notiz ändern“.
  4. Die App wendet die Änderung an und zeigt „Ergebnis der Sammeländerung“.
  5. Ich tippe „Fertig“ bzw. „Auswahl beenden“. Danach kann ich Kategorie und Empfänger wieder einzeln direkt in der Zeile korrigieren.
- **Ergebnis:** Alle gewählten Buchungen sind geändert; die Aktion ist als Gruppe rückgängig machbar.
- **Abnahmekriterien:**
  1. Die Sammelaktion wirkt auf alle gewählten Zeilen.
  2. Über 500 Zeilen wird abgewiesen: „Höchstens 500 Buchungen pro Sammeländerung auswählen.“
  3. Gesperrte (geprüfte) Buchungen werden nicht stillschweigend geändert; das Ergebnis nennt sie.
  4. Ist eine Buchung inzwischen weg, steht „Buchung nicht mehr verfügbar“.
  5. Eine Inline-Korrektur wirkt nur auf ihre Zeile und erhält angehakte Zeilen. Im ausdrücklichen Auswahlmodus bleiben die Inline-Felder geschlossen; die Sammelaktion bleibt der Schreibweg.
- **Status:** live (Sammelaktion); Zusammenspiel mit Inline-Empfänger lokal implementiert (#1098), Veröffentlichung und Nutzerabnahme ausständig. — **Verweis:** Y04, #1098

### K-06 – Kontostand prüfen und sperren
- **Story:** Als Nutzer möchte ich den App-Saldo mit dem Kontostand meiner Bank vergleichen und bestätigte Buchungen sperren, damit ein geprüfter Stand fix bleibt und nicht versehentlich verändert wird.
- **Ausgangslage:** Ich habe den Kontoauszug oder Bankstand vor mir, oder die App meldet „Konten prüfen“.
- **Ablauf:**
  1. Ich öffne ein Konto und tippe „Kontostand prüfen“ (oder in Heute „Konten prüfen“ › „Abgleichen“).
  2. Im Dialog „Kontostand prüfen · <Konto>“ ist „Saldo laut Bank“ mit dem bekannten Bankstand von heute vorbelegt, mit sichtbarem Datum. Ohne passenden Bankstand gebe ich den Betrag ein (Schuld als Minus); geprüft wird heute.
  3. Die App zeigt „App-Saldo gebucht“ und „Differenz“; Vorgemerktes wird nicht gezählt.
  4. Bei Differenz prüfe ich zuerst angebotene Kandidaten. Bleibt eine Differenz, sehe ich den Betrag neben „Ausgleich buchen und abschließen“. Unter „Mehr“ kann ich optional einen Grund und ein früheres Ausgleichsdatum angeben; die Kategorie bleibt wählbar.
  5. Ein Klick auf „Ausgleich buchen und abschließen“ erstellt den Ausgleich und sperrt die bestätigten Buchungen bis zum Stichtag. Ohne Differenz bestätige ich den passenden Stand wie bisher.
- **Ergebnis:** Prüfstand und Sperre sind gespeichert; die Kontoübersicht zeigt „Prüfstand“ mit Datum; Änderung nur mit Entsperrung, rückgängig machbar.
- **Abnahmekriterien:**
  1. Bankstand, Datum und Abrufzeit sind sichtbar.
  2. Passt der bekannte Bankstand von heute, bestätigt „Abgleich sperren bis heute“ mit einem Klick über die bestehende Bank-Sperraktion. Ohne passenden Bankstand bleibt die manuelle Prüfung erhalten.
  3. Ein Stichtag in der Zukunft wird abgewiesen („Geprüft wird höchstens bis heute.“).
  4. Ein ungültiger Betrag meldet „Bitte einen gültigen Betrag eingeben.“
  5. Der Ausgleichsgrund ist optional; leer bleibt er ohne Platzhalter gespeichert. „Mehr“ ist anfangs zugeklappt. Ein Ausgleich in einem bereits geprüften Zeitraum erfordert weiterhin die ausdrückliche Freigabe.
  6. Die Differenz wird vor der Bestätigung angezeigt; Vorbelegen allein bucht und sperrt nichts. Rückgängig stellt Prüfstand und Buchungsstatus gemeinsam wieder her.
  7. „Bestätigen“ bei einer vorgemerkten Bankbuchung wendet dieselbe Regel an wie die Statusänderung in der Buchungsliste (Zeile für Zeile). Die Meldung nennt die Anzahl bestätigter Buchungen; scheitert eine, bleiben die übrigen bestätigt und die fehlgeschlagene wird mit Grund aufgeführt (#1204).
- **Status:** live (bisherige Prüfung); Bankstand-Vorbelegung (#1095) und Ein-Klick-Ausgleich mit optionalem Grund (#1163) lokal implementiert, Veröffentlichung und Nutzerabnahme ausständig. — **Verweis:** Y05, #1095, #1163

- **Ergänzung Depot mit Verrechnungskonto:** live (Nutzerabnahme offen).
  - „Bestände prüfen“ ersetzt hier „Kontostand prüfen“. Der Dialog zeigt je Wert die Stückzahl der App und ein leeres Feld für die Stückzahl beim Anbieter (Komma, bis acht Nachkommastellen); geprüft wird heute. Ein verkaufter Wert ohne Stück erscheint nicht.
  - „Weiterer Wert beim Anbieter“ ergänzt einen Wert, den die App nicht führt; er ist immer eine Differenz.
  - „Bestände stimmen“ geht erst, wenn alle Stückzahlen gleich sind. Der Server vergleicht noch einmal selbst; bei einer Differenz nennt er Wert und beide Stückzahlen und speichert nichts. Es entsteht nie eine Ausgleichsbuchung.
  - Bargeld im Depotkonto ist nur eine Information. Rückgängig nimmt Prüfung und Sperre gemeinsam zurück.
  - Ändert sich danach ein Bestand am geprüften Tag, meldet „Prüfen“ dringend „Kontoprüfung stimmt nicht mehr“ mit Wert, geprüfter und jetziger Stückzahl.
  - Bei einer Umbuchung zwischen Depot und eigenem Verrechnungskonto ist die Depotseite sofort bestätigt; die Seite des Verrechnungskontos behält ihren Status.
  - Depots ohne Verrechnungskonto und alle anderen Konten prüfen wie bisher den Saldo.
- **Ergänzung Differenz mit Grund (F24):** live (Nutzerabnahme offen). Ergänzt „Bestände prüfen“.
  1. Jede Zeile mit Differenz hat eine Auswahl „Grund“, nichts ist vorausgewählt: „Gebühr in Stück“ (nur wenn der Anbieter weniger hat), „Staking oder Bonus“ (nur wenn er mehr hat), „Sonstiges“, „Fehlender Trade“.
  2. Bei „Fehlender Trade“ öffnet „Handel erfassen“ das Handelsformular mit Depot, Wertpapier, heutigem Tag und der Differenz als Stück. Danach zeigt die Prüfung die neuen Stückzahlen. Ein Wert, den die App nicht führt, lässt sich nur so lösen.
  3. Für die anderen Gründe steht unter „Wird am <Tag> gebucht, Betrag 0“ je Wert genau, was gebucht wird: Ein- oder Auslieferung, Stück und Grund. „n Differenzen buchen und abgleichen“ bucht und prüft in einem Schritt; ein Rückgängig nimmt alles zurück.
  4. Haben sich die Bestände der App inzwischen geändert, wird nichts gespeichert und der Dialog zeigt die neuen Zahlen.
  5. Es fließt kein Geld. Eine Gebühr in Stück senkt die Rendite, ein Bonus erhöht sie; der Einstand entfernter Stücke geht anteilig mit, ein Bonus hat Einstand 0. Der Kostenbericht zeigt nur Gebühren in Geld.
- **Ergänzung Hinweis am Konto (F16):** live (Nutzerabnahme offen). Stimmt der Saldo des letzten Prüftags nicht mehr, steht unter dem Kontosaldo derselbe Satz wie in „Prüfen“: bestätigter und jetziger Saldo, Differenz, Prüftag und Ursache, z. B. ein geänderter Startsaldo. Stimmt der Saldo wieder (auch durch Rückgängig oder eine neue Prüfung), verschwindet der Hinweis. Es wird nichts gebucht, angepasst oder entsperrt; Stückprüfungen zeigen hier keinen Hinweis.
- **Ergänzung neuer Abgleich-Dialog (F22):** live (Nutzerabnahme offen). Ersetzt im Ablauf die Schritte 2 bis 5 und in den Abnahmekriterien die Punkte 2, 5 und 7.
  1. „Saldo laut Bank“ ist anfangs leer, ohne Zahl als Platzhalter. Einen abgerufenen Bankstand übernehme ich mit „Bankstand vom <Tag> übernehmen: <Betrag>“.
  2. Die Hauptzahl ist „Differenz“: App samt ausgewählter Vorgemerkter minus Bank, positiv heißt, die App hat mehr. Ohne Differenz steht „0,00 € · stimmt überein“. Darunter stehen App bestätigt, ausgewählt und Bank.
  3. Alle vorgemerkten Buchungen bis zum Stichtag sind ausgewählt; jede Änderung wirkt sofort, ohne Abfrage. Umbuchungen heißen „Umbuchung von/auf <Gegenkonto>“. Bearbeiten und „Doppelte Buchung entfernen“ stehen als Symbol in der Zeile.
  4. Es gilt dieselbe Regel wie bei der Statusänderung in der Buchungsliste (#1204): Bankbuchungen lassen sich auswählen. Eine Buchung, die dort zuerst freigegeben werden muss, steht mit Grund da, ist aber nicht wählbar.
  5. Eine Zeile erklärt die Differenz: Buchung mit genau diesem Betrag, mögliche Doppelbuchung, vertauschtes Vorzeichen, letzte Prüfung stimmt nicht mehr; sonst „Keine einzelne Buchung erklärt diese Differenz.“ Mehrere passende Buchungen werden alle genannt, nichts wird automatisch gewählt.
  6. „Abgleichen“ bestätigt die ausgewählten Buchungen und sperrt in einem Schritt; ein Rückgängig nimmt alles zurück. Hat sich inzwischen etwas geändert, wird nichts gespeichert und der Dialog zeigt die neuen Zahlen. Mit Differenz ist „Abgleichen“ gesperrt.
  7. „Differenz ausbuchen …“ ist eine eigene Entscheidung mit Kategorie, Notiz, Datum und der genauen neuen Buchung. Ab 100 € oder bei mehr als 10 % des Bankstands (ab 10 €) bestätige ich die große Differenz gesondert.

### K-06b – Alle Konten auf einer Seite abgleichen (F23)
- **Story:** Als Nutzer möchte ich alle offenen Konten auf einer Seite mit der Bank vergleichen und die passenden gemeinsam abgleichen, damit ich nicht jedes Konto einzeln öffnen muss.
- **Ausgangslage:** Mehrere Konten sind zu prüfen; für manche liegt ein heute abgerufener Bankstand vor.
- **Ablauf:**
  1. Ich öffne „Alle Konten abgleichen“ in der Kontenübersicht oder „Konten zu prüfen“ auf Heute.
  2. Je Konto steht eine Zeile in der gewohnten Gruppenreihenfolge: Konto, App (samt Vorgemerkter bis heute), Bank, Differenz, Geprüft und eine Aktion. Ohne Bankstand von heute gebe ich den Saldo ein.
  3. Ohne Differenz gleiche ich die Zeile mit „Abgleichen“ ab. Mit Differenz öffnet „Ansehen“ den Dialog „Kontostand prüfen“ mit dem eingegebenen Saldo. Ein Depot mit Verrechnungskonto öffnet mit „Bestände“ die Stückprüfung, ein bewertetes Konto mit „Wert“ die Wertangabe.
  4. „Alle ohne Differenz abgleichen“ zeigt zuerst Konten, Beträge und die Zahl der Vorgemerkten; erst „n Konten abgleichen“ speichert.
- **Ergebnis:** Alle gewählten Konten sind geprüft und gesperrt; ein „Rückgängig“ nimmt alles zurück.
- **Abnahmekriterien:**
  1. Ein älterer Bankstand steht mit seinem Tag da, zählt aber nie als bestätigt.
  2. Hat sich ein Konto inzwischen geändert, wird für kein Konto etwas gespeichert; die Seite zeigt die neuen Zahlen.
  3. Fehlt ein App-Saldo, steht „–“ statt einer Null und es gibt nichts zu bestätigen.
  4. Die Seite ist nur mit der Tastatur bedienbar; nach dem Dialog steht der Fokus wieder in der Zeile. Bei 375 px gibt es kein seitliches Scrollen.
- **Status:** live (Nutzerabnahme offen) — **Verweis:** F23, #1499

### K-06c – Werte mehrerer Konten in einer Tabelle aktualisieren (F25)
- **Story:** Als Nutzer möchte ich die Werte meiner Kreditplattformen und Sachwerte in einer Tabelle eintragen, damit ich nicht jedes Konto einzeln öffnen muss.
- **Ausgangslage:** Mindestens zwei offene Konten (P2P oder sonstiger Vermögenswert) werden von Hand bewertet und haben keine Wertpapiere.
- **Ablauf:**
  1. Ich öffne „Werte aktualisieren“ auf „Alle Konten abgleichen“ oder in der Kontenübersicht. „Wert“ in einer Zeile öffnet dieselbe Tabelle beim passenden Konto.
  2. Je Konto steht eine Zeile: Konto, bisheriger Wert, sein Tag, neuer Wert (leer) und Änderung. Ein Stichtag gilt für alle, vorgegeben ist heute.
  3. „n Werte speichern“ speichert die ausgefüllten Zeilen; leere Zeilen bleiben unverändert.
- **Ergebnis:** Alle eingegebenen Werte sind gespeichert; ein „Rückgängig“ nimmt alle zurück.
- **Abnahmekriterien:**
  1. Es gelten dieselben Regeln wie beim einzelnen Wert: kein Tag in der Zukunft, vor der Kontoeröffnung oder in einem festgeschriebenen Zeitraum, kein negativer Wert.
  2. Ist eine Zeile ungültig oder hat sich ein bisheriger Wert inzwischen geändert, wird nichts gespeichert und das Konto genannt.
  3. Mit nur einem solchen Konto bleibt der bisherige Dialog „Wert aktualisieren“.
- **Status:** live (Nutzerabnahme offen) — **Verweis:** F25

### K-07 – Zuordnungsregeln („Immer so zuordnen“)
- **Story:** Als Nutzer möchte ich Zuordnungsregeln pflegen, damit wiederkehrende Bankbuchungen automatisch dem richtigen Empfänger und der richtigen Kategorie zugeordnet werden und ich sie nicht jeden Monat neu zuordne.
- **Ausgangslage:** Dieselbe Abbuchung taucht jeden Monat unter „Prüfen“ auf.
- **Ablauf:**
  1. Unter „Prüfen“ wähle ich bei einem Vorschlag „Immer so zuordnen“; oder ich öffne „Einstellungen › Zuordnungsregeln“ und wähle „Regel erstellen“.
  2. Ich lege Bedingungen fest („Alle Bedingungen“ oder „Beliebige Bedingung“): „Banktext enthält“, „Gegenpart genau“, Richtung, Betragsbereich.
  3. Ich lege Aktionen fest: Empfänger, Kategorie („Ohne Kategorie / Zu verteilen“) oder „Als Umbuchung auf Konto markieren“.
  4. Die Vorschau zeigt, welche bisherigen Buchungen die Regel getroffen hätte.
  5. Ich speichere („Zuordnungsregel gespeichert.“) und ordne die Reihenfolge; „Deaktivieren“, „Aktivieren“ und Entfernen sind möglich.
- **Ergebnis:** Neue Bankzeilen werden als Vorschlag zugeordnet; die App bucht nie ohne meine Bestätigung.
- **Abnahmekriterien:**
  1. Regel mit Bedingungen anlegen; Vorschau auf die Historie.
  2. Ändern, Deaktivieren und Entfernen sind per „Rückgängig“ rücknehmbar.
  3. Ein ungültiger Betrag meldet „Betrag prüfen. Beispiel: −12,50 oder 25,00.“
  4. Eine Regel ohne Aktion lässt sich nicht speichern.
  5. Eine höher stehende Regel hat Vorrang; die Reihenfolge ist änderbar.
- **Status:** live — **Verweis:** Y18

### K-08 – Belege fotografieren, hochladen und verknüpfen
- **Story:** Als Nutzer möchte ich Belege fotografieren oder hochladen und mit Buchungen verknüpfen, damit ich Nachweise (Steuer, Garantie) bei der Buchung habe.
- **Ausgangslage:** Ich habe einen Kassenbon oder eine Rechnung als Foto oder PDF.
- **Ablauf:**
  1. Ich öffne eine Buchung und gehe zum Abschnitt „Belege“.
  2. Ich tippe „Foto aufnehmen“ oder „Datei anhängen“ (höchstens 15 MB).
  3. Die App speichert und meldet „Beleg angehängt.“
  4. Ohne Buchung speichere ich über „Beleg unter Prüfen speichern“; später wähle ich „Buchung“ und ordne zu („Beleg zugeordnet.“).
  5. Ich öffne Vorschau oder lade herunter; „Verknüpfung entfernen“ löst den Beleg.
- **Ergebnis:** Der Beleg hängt an der Buchung; gelöst landet er wieder unter „Prüfen“.
- **Abnahmekriterien:**
  1. Der Beleg hängt an der Buchung; Vorschau und Download funktionieren.
  2. Die Verknüpfung ist rückgängig machbar.
  3. Eine Datei über 15 MB wird mit „Ein Beleg darf höchstens 15 MB groß sein.“ abgelehnt.
  4. Ohne Verbindung bleibt der Beleg „Wartet auf Senden“ und wird nicht doppelt gesendet.
  5. Im Datenschutzmodus ist die PDF-Vorschau ausgeblendet.
- **Status:** live — **Verweis:** Y21

### K-09 – Keine veraltete Tabelle bearbeiten
- **Story:** Als Nutzer möchte ich beim Wechsel von Konto oder Filter nie eine veraltete Tabelle bearbeiten, damit ich nichts auf das falsche Konto oder in die falsche Zeile buche.
- **Ausgangslage:** Ich wechsle in „Alle Buchungen“ das Konto oder einen Filter, während die Daten noch laden.
- **Ablauf:**
  1. Ich öffne „Alle Buchungen“ und wähle im „Buchungsfilter“ ein anderes „Konto“.
  2. Die Adresse ändert sich, die alte Tabelle wird sofort gesperrt.
  3. Die App lädt die neue Liste („Anzahl wird aktualisiert …“).
  4. Erst die neue Liste ist bearbeitbar.
- **Ergebnis:** Es wird nur die Tabelle bearbeitet, die zur Adresse passt.
- **Abnahmekriterien:**
  1. Nach dem Wechsel ist die alte Tabelle nicht bearbeitbar.
  2. Adresse (Filter in der URL) und Inhalt passen zusammen.
  3. Zurück-Taste stellt Filter und Tabelle gemeinsam wieder her.
  4. Auf langsamer Verbindung bleibt der Ladezustand sichtbar statt der alten Zeilen.
- **Status:** live — **Verweis:** #1074

### K-10 – Eindeutiger Speicherstatus und Wiederholungsschutz
- **Story:** Als Nutzer möchte ich bei jeder Änderung sehen, ob sie lokal, gesendet, gespeichert oder fehlgeschlagen ist, und sicher sein, dass Wiederholen nichts doppelt bucht, damit ich bei schlechter Verbindung nicht raten muss und keine Buchung doppelt entsteht.
- **Ausgangslage:** Ich speichere am Handy bei schlechtem Netz; die Schaltfläche bleibt lange gesperrt oder der Dialog zeigt „Wartet auf Verbindung“.
- **Ablauf:** (geplant)
  1. Ich speichere eine Buchung („Buchung speichern“).
  2. Die App zeigt „lokal gespeichert“, dann „wird gesendet“.
  3. Nach Antwort erscheint kurz eine Bestätigung („Buchung gesendet.“), die von selbst verschwindet; es bleibt keine Liste „Gespeicherte Änderungen“ und keine Buchungs-ID sichtbar (#1200). Sonst bleibt „Fehlgeschlagen“ bzw. „Wartet auf Verbindung“ mit „Jetzt senden“ stehen. Alte, auf dem Gerät gespeicherte Bestätigungen werden beim Start entfernt.
  4. Bei unklarem Empfang prüft die App zuerst den Serverstand, bevor sie erneut sendet; „Jetzt senden“ bleibt als Ausweg mit Warnung.
  5. Ich muss nicht neu laden, um den Stand zu erfahren.
- **Ergebnis:** Jede Änderung hat genau einen Zustand; derselbe Versuch erzeugt höchstens eine Buchung.
- **Abnahmekriterien:**
  1. Drei Zustände bleiben sichtbar (lokal, wird gesendet, fehlgeschlagen); „gespeichert“ zeigt nur die kurze Bestätigung, keine Liste (#1200).
  2. Doppeltes Senden (Doppelklick, Wiederholen) erzeugt genau eine Buchung.
  3. Verbindungsabbruch vor oder nach dem Speichern verliert und verdoppelt nichts.
  4. Der Warnhinweis bei unklarem Empfang bleibt erhalten.
  5. Eine bestätigte Änderung braucht kein Neuladen.
- **Status:** live (Stand 26.11.2026: alle verknüpften Issues erledigt; Nutzerabnahme offen) — **Verweis:** #1075
- Fehlt noch: Idempotenzschlüssel, durchgängige Zustandsanzeige, Tests für Verbindungsabbruch. Belege zeigen schon „Wartet auf Senden“/„Unsicher“.

### K-11 – Fremdwährungsbuchungen mit Originalbetrag
- **Story:** Als Nutzer möchte ich Fremdwährungsbuchungen mit Originalbetrag und EUR-Betrag sehen, damit ich Kurse nachvollziehe und Salden in Fremdwährung stimmen.
- **Ausgangslage:** Ich habe mit einer Karte in einer Fremdwährung gezahlt oder ein Konto in Fremdwährung.
- **Ablauf:**
  1. Ich öffne ein Fremdwährungskonto unter „Konten“.
  2. Die Tabelle zeigt Originalbetrag in der Währung und den EUR-Betrag; im Saldoverlauf wähle ich „Saldoverlauf Währung“.
  3. Fehlt ein Kurs, steht „Kurs fehlt“.
  4. Ich sehe die EUR-Bewertung mit Tageswerten und Kursen.
- **Ergebnis:** Nur Anzeige; EUR-Werte nutzen die gespeicherten EZB-Kurse.
- **Abnahmekriterien:**
  1. Originalbetrag und EUR-Betrag sind sichtbar.
  2. Ein fehlender Kurs wird gemeldet („Kurs fehlt“), es wird keine Parität angenommen.
  3. Währungskennzeichen stehen durchgängig in Tabellen, Diagrammen und Abgleich.
- **Status:** teilweise — **Verweis:** I13
- Fehlt noch: durchgängige Währungskennzeichnung in allen Tabellen, Diagrammen und im Abgleich; vollständige historische Kurse.

### K-12 – Umbuchung und Wertpapierkauf als ein Vorgang
- **Story:** Als Nutzer möchte ich Umbuchungen und Wertpapierkäufe als einen zusammengehörigen Vorgang mit Zustand „unterwegs“ sehen, damit nichts doppelt oder fehlend wirkt, wenn die zwei Banken zu verschiedenen Zeiten buchen.
- **Ausgangslage:** Ich überweise Geld aufs Depot und kaufe ein Wertpapier; Abgang und Eingang erscheinen an verschiedenen Tagen.
- **Ablauf:** (geplant, laut Issue)
  1. Ich öffne den Vorgang beim Konto: Umbuchung vom Girokonto auf das Verrechnungskonto, dort anschließend der Kauf.
  2. Eine Vorschau zeigt Bankabgang, Bankeingang, Gebühren, Kauf und Stückzahl, je Seite mit eigenem Datum und Status.
  3. Ist nur der Abgang bestätigt, steht der Vorgang auf „unterwegs“; das Empfängerkonto ändert sich noch nicht und es braucht keine Ausgleichsbuchung.
  4. Trifft der Eingang ein, verknüpft die App die vorhandene Buchung, statt eine neue anzulegen.
- **Beispiel:** Am Montag überweise ich 500 € vom Girokonto aufs Verrechnungskonto. Das Girokonto zeigt den Abgang sofort, der Vorgang steht auf „unterwegs“. Am Mittwoch kommt das Geld an; die App verknüpft die Bankbuchung und der Vorgang gilt als angekommen. Am selben Tag kaufe ich 10 Stück zu je 45 € (450 €) plus 5 € Gebühr; 45 € bleiben auf dem Verrechnungskonto. Alles hängt an einem Vorgang.
- **Ergebnis:** Ein Vorgang mit mehreren Seiten statt getrennter Buchungen.
- **Abnahmekriterien:**
  1. Ein Vorgang zeigt beide Seiten, Gebühren und Kauf.
  2. „Unterwegs“ endet mit dem Eingang.
  3. Nur dokumentierte Seiten werden bestätigt; vorhandene Buchungen werden bevorzugt verknüpft.
  4. Ein Abgang ohne Gegenseite hebt den bestätigten Saldo des Empfängers nicht an.
- **Status:** live (Stand 26.11.2026: alle verknüpften Issues erledigt; Nutzerabnahme offen) — **Verweis:** #1080
- Fehlt noch: gesamter Vorgang (Vorschau, Zustand „unterwegs“, Verknüpfung). Der Vorgang wird beim Konto geöffnet (Entscheidung 15.11.2026).

### K-13 – Wertpapierüberträge mit Kostenbasis
- **Story:** Als Nutzer möchte ich Wertpapierüberträge mit belegter Kostenbasis erfassen, damit Gewinne und Verluste nach einem Depotwechsel stimmen.
- **Ausgangslage:** Ich übertrage Stücke desselben Wertpapiers von einem Depot in ein anderes.
- **Ablauf:** (geplant; das Issue beschreibt zunächst nur die Prüfung, Stufe A)
  1. Ich öffne unter „Vermögen“ eine einfache Maske für den Übertrag, z. B. „von Broker A zu Broker B“.
  2. Ich wähle Wertpapier, Stückzahl, Quell- und Zieldepot und nenne Kostenbasis und Beleg.
  3. Die App prüft, dass Stückzahl und Basis erhalten bleiben (FIFO oder Durchschnitt), und bucht beide Seiten gemeinsam ohne realisierten Gewinn.
  4. Bei unbekannter Basis bleibt der Fall zur manuellen Prüfung.
- **Ergebnis:** (geplant) Stücke, Einstandswerte und Kaufdaten bleiben erhalten; es entsteht kein realisierter Gewinn.
- **Abnahmekriterien:**
  1. Der Übertrag nennt Kostenbasis und Beleg.
  2. Eine unbekannte Basis bleibt unbekannt und geht in die manuelle Prüfung.
  3. Scheitert die zweite Seite, bleibt keine Hälfte stehen.
  4. Rückgängig stellt beide Seiten her.
- **Status:** zurückgestellt (Issue nicht geplant geschlossen; Stand 26.11.2026) — **Verweis:** #520
- Wird noch nicht gebaut; bleibt offener Punkt (Entscheidung 15.11.2026). Gleiche Funktion wie V-17.
- Fehlt noch: Nachweis der Erhaltung (Stufe A), danach Speicherung, Schnittstelle und Oberfläche.

### K-14 – Record a currency exchange in EUR

- **Story:** I want to record a currency exchange using ordinary EUR bookings so that the register matches my bank statement and I can look up the original amount.
- **Starting point:** My statement shows an exchange credit on a EUR account.
- **Steps:**
  1. Under “Konten”, open the receiving EUR account. Open the credit if it already exists in the register. For a new credit, open “Buchung” in the desktop header or tap the phone’s plus button (“Buchung erfassen”). Choose “Einnahme” and enter the booking date and actual EUR credit from the statement.
  2. Put the original amount and currency in “Notiz”. If the statement itemizes a fee withheld from the credit, keep the net credit as “Betrag” and choose “Kategorie hinzufügen”. Enter the documented gross credit on the first line (for example, “Zu verteilen” on a budget account) and the fee as a negative amount on the line categorized under “Bank und Gebühren”. Check that “Rest” is zero for a split, then choose “Speichern”.
  3. Record any separately debited fee as a normal EUR “Ausgabe” on the account that was charged. Select a category from “Bank und Gebühren”. If the fee already exists in the register, categorize that booking.
- **Synthetic example:** The statement shows a €92.00 credit for exchanging 100 USD and a separate €0.50 debit. Save the credit with the note “100 USD” and categorize the debit under “Bank und Gebühren”. If both entries are on the same account, its net change is 9,150 cents.
- **Acceptance criteria:**
  1. EUR amounts match the statement. The foreign amount and currency appear in the searchable note. The workflow uses only EUR bookings and stores no exchange rate.
  2. A documented fee appears once under “Bank und Gebühren”. For a net credit of 9,150 cents with a documented gross credit of 9,200 cents and a withheld fee of 50 cents, the signed lines are 9,200 and −50 cents in the same booking. If the statement shows only a net credit, record that amount without inferring a fee.
  3. Each manual save uses the existing “Rückgängig” action for that booking, including all lines of a split.
- **Status:** live, using the existing booking form. **Reference:** #519, project lead decision on 2026-11-23.

### K-15 – Bankzeilen automatisch lesen
- **Story:** Als Nutzer möchte ich Bankzeilen automatisch lesen lassen, damit ich weniger abtippe und neue Umsätze zur Prüfung bereitstehen.
- **Ausgangslage:** Bankumsätze sollen ohne Tippen in die App kommen.
- **Ablauf:**
  1. Ich verbinde die Bank unter „Einstellungen › Datenquellen“ (Zustimmung bei der Bank).
  2. Nachts liest die App neue Umsätze.
  3. Neue Zeilen erscheinen unter „Prüfen“ (`/konten/pruefen`) ungeprüft und ohne Kategorie.
  4. Ich bestätige, ordne zu (Vorschlag übernehmen) oder verwerfe. Gehört eine Zeile eindeutig zu einer wiederkehrenden Ausgabe, wird deren Fälligkeit automatisch verknüpft (siehe P-09); bei Mehrdeutigkeit oder abweichendem Betrag erscheint der Vorschlag „Abbuchung zuordnen“.
  5. Läuft die Zustimmung ab, erneuere ich sie in „Datenquellen“.
- **Ergebnis:** Bestätigte Zeilen werden Buchungen; nichts wird ohne meine Bestätigung gebucht.
- **Abnahmekriterien:**
  1. Der Abruf läuft nachts; neue Zeilen landen ungeprüft im Posteingang.
  2. Ein Doppel einer vorhandenen Buchung wird erkannt und nicht zweimal gebucht.
  3. Fällt die Bank aus, zeigt „Prüfen“ „Bank: nicht verbunden“ bzw. eine Datenwarnung, keine stille Lücke.
  4. Abgelaufene Zustimmung wird gemeldet.
  5. Eine eindeutig passende Abbuchung mit passendem Empfänger, Kontakt oder gelerntem Banknamen verknüpft die Fälligkeit der wiederkehrenden Zahlung automatisch und rückgängig-fähig; ohne Gegenpart-Treffer bleibt es ein Vorschlag in „Prüfen“, ebenso bei Unklarheit (#1102). Der automatische Lauf verändert weder Einnahmen noch bestehende Verknüpfungen und markiert überfällige offene Fälligkeiten nicht als „ausgefallen“.
- **Status:** teilweise — **Verweis:** Y19, Y20
- Fehlt noch: vollständiger nächtlicher Abruf mit Nachholen (Y20) und die Abnahme mit echten Bankdaten.

### K-06a – Geprüfte Buchung ausdrücklich zur Bearbeitung freigeben

- **Story:** Als Nutzer möchte ich eine bereits abgeglichene Buchung nach einer Rückfrage korrigieren können.
- **Ablauf:** Ich wähle eine abgeglichene Buchung zur Bearbeitung. Im Redesign erscheint vor dem Formular „Geprüfte Buchung wirklich bearbeiten?“ und erklärt den Abgleichschutz sowie mögliche Auswirkungen auf Kontostand und Kontaktanteile. „Abbrechen“ oder Escape schließt die Rückfrage ohne Formular; „Bearbeitung freigeben“ öffnet das Formular mit aktivierter Freigabe für die anschließende Änderung oder Löschung. Ich kann „Trotzdem ändern“ wieder ausschalten; erneutes Einschalten fragt nochmals nach.
- **Abnahmekriterien:** Die Rückfrage speichert nichts und vor Bestätigung ist kein Formular eingebunden. Tab und Umschalt+Tab bleiben bei den Antworten. Nach Abbruch kehrt der Fokus zur auslösenden Bearbeiten-Aktion zurück. Erst die bestätigte Freigabe setzt beim Speichern das bestehende API-Flag `unlockReconciled`; die Änderung bleibt rückgängig machbar. Erneutes Öffnen derselben oder einer anderen abgeglichenen Buchung fragt neu; eine Freigabe wird nicht übertragen. Ohne Redesign bleibt die bestehende Freigabe im Formular erhalten.
- **Weiterer Ablauf:** Weicht nach einer Änderung oder Löschung der gebuchte Saldo vom letzten nachweislich bestätigten Abgleich ab, erscheint unter „Prüfen › Aufgaben › Weitere Aufgaben“ eine dringende Aufgabe mit Konto, Abgleichdatum, bestätigtem und aktuellem Saldo sowie Differenz. „Kontostand prüfen“ öffnet den bestehenden Abgleich. Die Aufgabe lässt sich nicht als erledigt wegklicken; ein passender neuer Abgleich oder Rückgängig entfernt sie automatisch.
- **Weitere Abnahmekriterien:** Der Hinweis vergleicht nur den neuesten Abgleich bis heute und verwendet dessen unveränderten bestätigten Saldo. Vorgemerkte und spätere Buchungen zählen wie bisher nicht zum gebuchten Stichtagssaldo. Reines Lesen schreibt nichts; Rückgängig stellt auch die abgeleitete Aufgabe wieder her. „Kontostand prüfen“ öffnet den Abgleich genau des betroffenen Kontos; das Öffnen bestätigt keinen neuen Stand. Historische Checkpoints ohne protokollierte Bestätigung werden in diesem Teil nicht nachträglich als belegter Abgleich interpretiert.
- **Follow-up (#1108):** The opening question shows the recorded review or reconciliation date when available. A booking explicitly accepted in Prüfen has its own audited acceptance in the same group as its status change. An economic change or deletion requires the explicit `unlockReconciled` API flag. Reconciled edits (including month-close reconciliations) and review overrides record the actor, timestamp, affected bookings, operation and reason. Cancel and Escape leave the booking intact. One Undo reverses the whole action.
- **Status:** Prepared for review. Historical records without distinct review or reconciliation evidence do not acquire an inferred acceptance date. See C-08 for contact allocation protection.

### K-05d – Transfer in transit before a securities purchase (#1080)

- **Story:** As a user, I want to record a documented bank debit while the settlement account has not yet received the money.
- **Flow (first API slice):** A caller explicitly submits `bankLegs.from` and `bankLegs.to`, each with its own date and pending/confirmed status, to `POST /api/bookings` with `type: transfer`. The recipient stays pending until its receipt is documented; the existing booking PATCH can then confirm that side independently.
- **Acceptance criteria:**
  1. Checking/savings transfers retain both supplied dates and statuses. A confirmed debit with a pending receipt reduces only the source's confirmed balance, including after the pending receipt's date.
  2. Exactly two opposite integer-cent bookings are created, without an extra balancing booking or category activity between budget accounts. Creation, audit, delivery receipt and grouped undo/redo remain atomic.
  3. Retrying the same idempotency key replays the result; changing either side's intent conflicts without writes. Invalid dates, reconciled status, incomplete side intent, non-bank accounts, a debit before the recipient account opens and competing `bankStatus` are rejected. The existing five-day date window remains enforced.
  4. Requests without `bankLegs` preserve their canonical idempotency representation and the separate cash/bank status policy. Equal-date transfers move both legs together on date edits. For independently dated bank pairs only the edited leg moves; a debit after receipt or before either account opens is refused with a typed German error. The existing reconciled-pair lock and five-day window remain enforced. Other transfer kinds retain paired-date editing.
  5. All household net-worth totals (Heute, Vermögen and reports) and their daily histories use the shared `bankTransferTransitCents` domain function through the central portfolio valuation. They count each whole same-currency bank transfer exactly once across its two dates, including existing independently dated pairs. Account balances stay bank-true per leg date. Between debit and receipt, the amount sits in the recipient's pending-inclusive valuation, not its confirmed balance; no booking or balance correction is created. After the receipt date, the ordinary pending booking replaces that valuation correction. Account previews include the pending receipt once on its date; household forecasts retain its value once in the starting valuation.
- **Status:** teilweise live (Geld unterwegs #1135/#1195 erledigt; Stand 26.11.2026) — **Verweis:** #1195

### K-16 – Depotseite: Entwicklung, Registerkarten und Verrechnungskonto (#1346)
- **Story:** Als Nutzer möchte ich auf der Seite eines Depots dessen Entwicklung als Grafik sehen und zwischen Bestände, Trades und Verrechnung wechseln, damit ich Wert und Rendite auf einen Blick erfasse und das Verrechnungskonto sofort neben dem Depotwert finde.
- **Ausgangslage:** Ich öffne unter „Konten“ ein Depot (Typ Wertpapierdepot oder Krypto).
- **Ablauf:**
  1. Oben stehen der Depotwert und rechtsbündig daneben der Saldo des Verrechnungskontos; ein Tipp darauf öffnet das Verrechnungskonto. „Bargeld im Depotkonto“ erscheint nur, wenn das Depot eigenes Bargeld hat.
  2. Die Grafik „Depotentwicklung“ zeigt standardmäßig 1 Jahr. Mit „Wert“ und „Rendite“ wechsle ich zwischen Tageswert in EUR und zeitgewichteter Rendite; mit 3 M, YTD, 1 J, 3 J, Alles ändere ich den Zeitraum.
  3. Die Registerkarten Bestände, Trades und Verrechnung lassen sich per Tippen oder mit den Pfeiltasten (Links, Rechts, Pos1, Ende) wählen; die Auswahl steht in der Adresse (`?depot=…`) und bleibt nach dem Neuladen erhalten.
  4. Der Zurück-Pfeil steht links neben dem Titel und überdeckt ihn nicht.
  5. Über der Grafik stehen Wert, Eingezahlt, Gewinn im Zeitraum und zeitgewichtete Rendite, bei „Rendite“ auch der größte Rückgang. Die Grafik hat eine beschriftete Wert- und Datumsachse; „Wert“ zeigt zusätzlich die Linie „Eingezahlt“ und Punkte für Zu- und Abflüsse, „Rendite“ die 0-%-Linie. Mit Maus, Finger oder Pfeiltasten lese ich jeden Tag ab.
  6. Unter „Trades“ steht je Trade eine Zeile mit Datum, Wertpapier, Art, Stück, Kurs, Betrag, Gebühren und Steuern (am Telefon zwei Zeilen ohne Gebühren und Steuern). Ein Klick auf die Zeile öffnet „Handel bearbeiten“ mit allen Angaben samt Notiz.
- **Ergebnis:** Die Seite zeigt Wert, Verlauf und Rendite desselben Depots mit derselben Bewertung wie der Depotvergleich (Report 4.1).
- **Abnahmekriterien:**
  1. Die Grafik nutzt dieselbe Tagesbewertung und dieselbe zeitgewichtete Rendite wie der Depotvergleich; der letzte Wert entspricht dem Depotwert.
  2. Unter den Registerkarten steht keine doppelte Überschrift mit demselben Namen.
  3. Ohne Verrechnungskonto entfällt dessen Anzeige; ohne eigenes Bargeld entfällt die Zeile „Bargeld im Depotkonto“.
  4. Auf dem Telefon bleiben alle Bedienelemente mindestens 44 px groß, es gibt kein seitliches Scrollen.
  5. Der Abstand zwischen Wert und Eingezahlt am letzten Tag ist genau der Gewinn im Zeitraum des Depotvergleichs. Hält das Depot am ersten Tag schon Werte, heißt die Linie „Eingezahlt inkl. Startwert“.
- **Status:** live (Stand 26.11.2026: alle verknüpften Issues erledigt; Nutzerabnahme offen) — **Verweis:** #1346

### K-17 – Kommend im Konto: nächster Monat, Saldo daneben
- **Story:** Als Nutzer möchte ich im Bereich „Kommend“ eines Kontos nur die Zahlungen der nächsten Wochen sehen und neben jeder Zeile den Kontostand danach, damit ich auf dem Telefon sofort erkenne, wie weit das Geld bis zum nächsten Gehalt reicht.
- **Ausgangslage:** Ich öffne ein Girokonto auf dem Telefon; „Kommend“ ist aufgeklappt.
- **Ablauf:**
  1. Geplante wiederkehrende Zahlungen erscheinen nur, wenn sie in den nächsten 31 Tagen fällig sind; eine jährliche Sonderzahlung im Juni erscheint im November also noch nicht. Mit einem „Bis“-Filter sehe ich auch spätere Termine.
  2. Bereits erfasste zukünftige Buchungen erscheinen immer.
  3. Auf dem Telefon steht das Datum einmal als Tagesüberschrift (z. B. „Mo 01.12.“) vor den Zeilen dieses Tages. Jede Zeile zeigt oben Empfänger und Betrag, darunter die Kategorie und rechts den voraussichtlichen Kontostand danach. Den Kontonamen zeigt nur „Alle Buchungen“.
  4. „Kommend“ ist eine reine Vorschau ohne „Jetzt buchen“ und „Überspringen“: ein Tipp auf eine erfasste zukünftige Buchung öffnet die Buchung (dort lässt sich z. B. das Datum ändern), ein Tipp auf eine geplante Zahlung öffnet sie unter Plan › Erwartet (dort Termin streichen, verknüpfen oder als ausgefallen markieren). Ein kleines Symbol unterscheidet geplant (Wiederholung) und erfasst (Kalender).
- **Ergebnis:** Kompakte, gleich aufgebaute Zeilen mit laufendem Kontostand.
- **Abnahmekriterien:**
  1. Kein Termin mehr als 31 Tage nach heute ohne passenden „Bis“-Filter.
  2. Der Kontostand je Zeile ist derselbe wie in der Saldo-Spalte am Desktop.
  3. Aufgeteilte zukünftige Buchungen erscheinen auf dem Telefon nicht mehr als zerrissene Tabellenzeile.
  4. (#1499) „Kommend“ zeigt jeden offenen Termin bis zum nächsten Gehalt plus 30 Tage (ein „Bis“-Filter erweitert), auch heute fällige und überfällige („offen“) sowie Umbuchungen, die von einem anderen Konto hereinkommen. Tabelle, Saldoverlauf, Zahlungen und Heute rechnen denselben Kontostand.
  5. (#1499) Am selben Tag zählen Abbuchungen vor Eingängen. Fällt der Stand dabei unter null, steht der tiefste Stand des Tages neben dem Tagesendstand.
- **Status:** live seit 26.11.2026 (#1351, fc819ad6), Nutzerabnahme offen — **Verweis:** #1351, Owner-Feedback 25.11.2026

### K-18 – Geplanten Termin auf einen anderen Tag legen
- **Story:** Als Nutzer möchte ich eine geplante, noch nicht gebuchte Zahlung aus „Kommend“ heraus auf einen anderen Tag legen, damit Vorschau und Prognose stimmen, wenn eine Zahlung früher oder später kommt, ohne die Regel zu ändern.
- **Ausgangslage:** In „Kommend“ steht eine wiederkehrende Zahlung, die diesmal an einem anderen Tag abgebucht wird.
- **Ablauf:**
  1. Ich tippe auf die Zeile und wähle für diesen einen Termin ein neues Datum.
  2. Kommend, Heute und Prognose zeigen den Termin am neuen Tag; die Regel und alle anderen Termine bleiben unverändert.
  3. Rückgängig stellt das ursprüngliche Datum wieder her.
- **Ergebnis:** Nur dieser Termin ist verschoben.
- **Abnahmekriterien:**
  1. Die Verschiebung verdoppelt den Termin nicht und erzeugt keine Buchung.
  2. Die Bank-Zuordnung findet den Termin am neuen Datum.
- **Status:** live mit Train 23 (Nutzerabnahme offen) — **Verweis:** #1360

### K-19 – Buchungszeilen am Telefon lesbar (#1353)
- **Story:** Als Nutzer möchte ich in „Alle Buchungen“ und im Kontoverlauf am Telefon die Kategorie lesen können, Umbuchungen nur einmal sehen und im Konto den Saldo nach jeder Buchung kennen.
- **Ablauf:**
  1. Zweite Zeile in „Alle Buchungen“: Kategorie zuerst, dann Konto, zuletzt die Notiz; bei Platzmangel kürzt zuerst die Notiz, dann das Konto, die Kategorie behält ihre Breite.
  2. Eine Umbuchung zeigt „Umbuchung von …“ nur als Titel, nicht nochmals in der zweiten Zeile.
  3. Im Verlauf eines einzelnen Kontos steht rechts unter dem Betrag der Saldo nach der Buchung (wie in „Kommend“); „Alle Buchungen“ zeigt ihn nicht.
  4. Eine Kategorie zeigt ein Symbol: das Emoji; das Klassenquadrat entfällt im Redesign (Register, Plan-Mehrmonatsansicht, Ziele).
- **Status:** live mit Train 23 (Nutzerabnahme offen) — **Verweis:** #1353

- Kontaktanteile werden nur in Euro erfasst; Rechnen im Feld (z. B. 1809,61/2) ersetzt Prozente (Owner 26.11.2026).

- **Ergänzung Blueprint-Breite (#1430):** live (Nutzerabnahme offen). Die Kontenübersicht (Kennzahl, Kontentabelle, geschlossene Konten) nutzt wie alle anderen Seiten die volle Seitenbreite statt 960 px; Zahlen, Spalten und Reihenfolge sind unverändert.

- **Ergänzung Blueprint-Kennzahl (#1440):** live (Nutzerabnahme offen). „Saldo Budget-Konten“ nutzt dieselbe Hauptkennzahl wie Vermögen, Schulden und Reports; Zahl, Quellenhinweis und Prüfstand unverändert.

- **Ergänzung Monatsabgleich (#1465):** live (Nutzerabnahme offen). Jedes Konto zeigt in Seitenleiste und Übersicht seinen eigenen Saldo; Depot-Cash bleibt beim Depot. „Kontostand prüfen“ zeigt den Saldo mit Vorgemerkten und bestätigt alle Vorgemerkten bis zum Stichtag in einem Schritt, der Rest wird ein Ausgleich. Auf der Kontoseite gibt es „Bank jetzt abrufen“. Im Buchungsdialog startet Tippen im Kategoriefeld eine neue Suche, Kontakt-Buchungen nennen fehlenden Empfänger und Notiz sofort, „Speichern und neu“ behält Datum und Konto.

- **Ergänzung Tastaturweg im Buchungsdialog (#1467):** live (Nutzerabnahme offen). Am Desktop führt Tab durch Betrag → Empfänger → Datum → Kategorie → Notiz. Status, Kalender, Wiederholen, Konto und „Zeile hinzufügen“ liegen nicht mehr auf dem Vorwärtsweg; sie bleiben mit Umschalt+Tab und der Maus erreichbar, das Datum lässt sich im Textfeld tippen. Am Handy und bei Umbuchungen bleibt die Reihenfolge unverändert.
- **Ergänzung Reihenfolge des Tastaturwegs (#1477):** live (Nutzerabnahme offen). Am Desktop führt Tab jetzt durch Datum → Empfänger → Kategorie → Notiz → Betrag. Der Dialog öffnet weiter im Betrag: ein Tab beginnt den Weg beim Datum; wer den Betrag zuerst tippt, wird nach der Notiz nicht noch einmal danach gefragt. Steht schon ein Empfänger, führt Tab aus dem Betrag zu „Speichern“.
- **Ergänzung Beträge im Buchungsdialog (#1499, F20):** live (Nutzerabnahme offen). Ein Minus im Betrag bricht die Maske nicht mehr ab: Bei „Einnahme“ steht am Feld „Negativer Betrag: als Ausgabe erfassen?“, bei „Ausgabe“ umgekehrt; „Ja, umstellen“ wechselt die Art, macht den Betrag positiv und behält alle anderen Eingaben. Eine Umbuchung mit Minus wird am Feld abgelehnt. Ein einzelner Betrag ist höchstens 1 Milliarde Euro; eine Buchung über 0 wird abgelehnt, außer ihre Zeilen heben sich auf. Fällt die Maske aus, bleibt die Seite dahinter bedienbar.
- **Ergänzung Enter im Empfängerfeld (#1499, F28):** live (Nutzerabnahme offen). Sobald Text im Feld steht, ist der gleichnamige, sonst der erste Vorschlag markiert; Enter übernimmt ihn und speichert nicht. Esc oder Tab behält den getippten Text als neuen Empfänger, Strg+Enter speichert wie bisher.
- **Ergänzung Weitergegebene Einnahme (#1499, F4):** live (Nutzerabnahme offen). Bei einer Ausgabe ist im Kategoriefeld „Zu verteilen“ wählbar; dann ist die Einnahmeart Pflicht (z. B. Geschenke). „Zu verteilen“ sinkt um genau diesen Betrag, die Reports zeigen eine kleinere Einnahme dieser Art und keine Ausgabe.
- **Ergänzung Kategorie direkt in der Zeile (#1499, F27):** live (Nutzerabnahme offen). Ein Klick auf die Kategorie öffnet in der Zeile die durchsuchbare Kategorieliste. Tippen filtert nur; erst Enter oder ein Klick speichert. Esc oder das Verlassen des Feldes ändert nichts, der Fokus kehrt in die Zelle zurück. „Neue Kategorie …“ und „ohne Kategorie“ bleiben wählbar.
- **Ergänzung Lesbare Namen (#1499, F29):** live (Nutzerabnahme offen). In „Alle Buchungen“ und im Konto bekommen Namen den Vorrang: Der Stift braucht nur Platz, wenn die Zeile benutzt wird, der Dispo-Rahmen steht bei schmalem Fenster nur noch im Kopf statt in jeder Zeile. Bei einer Umbuchung nennt die Kategorie-Spalte das andere Konto. Den vollen Text zeigen Darüberfahren und Tastaturfokus.
- **Ergänzung Buchungsdetails (#1499, F30):** live (Nutzerabnahme offen). Die Buchungsdetails beginnen mit jeder Teilbuchung (Kategorie, Umbuchungskonto, Kontakt oder Einnahmeart, Betrag, Notiz), danach folgt die Notiz der Buchung; beides nur, wenn es vorhanden ist.
- **Ergänzung Löschen im Buchungsdialog (#1499, F31):** live (Nutzerabnahme offen). „Löschen“ steht links in Rot, getrennt von „Verwerfen“ und „Speichern“ rechts; mit Tab ist es das letzte Feld. „Rückgängig“ bleibt, eine zweite Rückfrage gibt es nicht.
- **Ergänzung Händlername statt Banktext (#1499, F5):** live (Nutzerabnahme offen). Eine Kartenzeile der Bank zeigt nur den Händler. Der vollständige Banktext steht in den Buchungsdetails und wird von der Suche weiter gefunden; gespeicherte Empfänger und Zuordnungen ändern sich nicht.
