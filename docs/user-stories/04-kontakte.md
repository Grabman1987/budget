# User-Stories – Kontakte

Bereich: „Konten › Kontakte“ (`/konten/kontakte`, Kontoblatt je Person unter `/konten/kontakte/$id`) und „Einstellungen › Kontakte“ (Stammdaten). Status und Verweise wie in `docs/USER-STORIES.md`. Story-IDs: C-*.

### C-01 – Forderungen und Guthaben je Kontakt führen
- **Story:** Als Nutzer möchte ich Kontakte mit Forderungen (Auslagen) und Guthaben führen, damit ich jederzeit weiß, wer mir wie viel schuldet, und mein Vermögen nicht um Geld überhöht ist, das ich nur vorgestreckt habe.
- **Ausgangslage:** Ich habe für jemanden bezahlt oder jemand hat mir Geld zurückgegeben.
- **Ablauf:**
  1. Ich erfasse in „Buchung erfassen“ eine Ausgabe und tippe in der Teilzeile auf „Für Kontakt auslegen“; ich wähle „Kontakt wählen“ oder „Kontakt neu anlegen“. Alternativ lege ich in „Konten › Kontakte“ mit „Kontakt anlegen“ einen „Neuer Kontakt“ an („Kontakt angelegt.“).
  2. Ich öffne „Konten › Kontakte“; die „Kontaktübersicht“ zeigt je Kontakt den „Saldo“.
     Widerspricht die gespeicherte Verrechnung eines Kontakts seinen Buchungen, bleibt die Liste benutzbar: dieser Kontakt zeigt seinen einfachen Saldo (Summe der Bewegungen) und den Hinweis „Verrechnung prüfen“ mit Link zur Detailseite; der Kontakt bleibt aus den Summen „Forderungen/Guthaben“ heraus und steht darüber separat („n Kontakte mit unklarer Verrechnung · Saldo … nicht in den Summen enthalten“, mit Sprung zur Zeile); Heute und das Vermögen werfen dadurch keinen Fehler, die Fälligkeitserinnerungen zählen ihn als nicht verfügbar (#1174).
  3. Ich öffne einen Kontakt; der „Verlauf“ zeigt Auslagen, Rückzahlungen und Ausgleiche.
  4. Kommt Geld zurück, erfasse ich eine Buchung mit „Rückzahlung von Kontakt“ oder tippe im Kontakt auf „Rückzahlung buchen“.
  5. Ohne Rückzahlung bleibt die Auslage offen und mindert mein Vermögen.
- **Ergebnis:** Der Kontaktsaldo ist gebucht; Vermögen und Heute berücksichtigen die offene Forderung.
- **Abnahmekriterien:**
  1. Der Kontakt zeigt Saldo und Verlauf.
  2. Eine Auslage mindert das Vermögen bis zur Rückzahlung.
  3. Ohne Kontaktbuchungen steht „In diesem Monat gibt es noch keine Kontaktbuchungen.“
  4. Ausgeglichene Kontakte stehen am Ende der Liste hinter dem Aufklapper „› Ausgeglichene Kontakte (n)“ und klappen nach unten auf (#1347). Der frühere Umschalter „Salden / Offene Posten“ hatte keine Wirkung auf die Daten und ist entfernt; „Bericht wechseln“ steht am Seitenanfang in der Kopfzeile (am Telefon im Berichtskopf).
  5. Ein Rückgängig („Rückgängig gemacht.“) stellt den vorherigen Saldo her.
- **Status:** live — **Verweis:** Y15

### C-02 – Abrechnung je Kontakt
- **Story:** Als Nutzer möchte ich je Kontakt eine Abrechnung mit laufendem Saldo abrufen, damit ich sie der Person vorlegen oder verschicken kann und beide denselben Stand sehen.
- **Ausgangslage:** Jemand fragt, was er mir noch schuldet, oder ich will Auslagen einfordern.
- **Ablauf:**
  1. Ich öffne „Konten › Kontakte“ und wähle den Kontakt.
  2. Der „Kontaktkontoauszug“ ist eine Tabelle mit „Datum“, „Empfänger“, „Betrag“ (mit Vorzeichen: Auslage plus, Rückzahlung minus) und „Verrechnen“ (Häkchen). Bei teilweise gedeckten Auslagen steht unter dem Betrag „Rest …“. Im Bericht „Kontakte“ sind die Zeilen nach Monaten gruppiert; nach jedem Monat steht „Stand Ende <Monat>: <Kontakt> schuldet dir …“ / „Guthaben …“ / „ausgeglichen“. Sichtbar ist alles seit dem letzten Stand 0; Älteres liegt unter „Vergangene Buchungen“. Die Fußzeile zeigt „Offen:“ und ggf. „Guthaben:“ mit „Guthaben ändern“.
  3. Ich blättere zu älteren oder späteren Bewegungen.
  4. Ich tippe „Text zum Kopieren“ und füge den Abschnitt in eine Nachricht ein; die App meldet „Abschnitt kopiert.“
- **Ergebnis:** Nur Anzeige und Zwischenablage; nichts wird gebucht oder versendet.
- **Abnahmekriterien:**
  1. Die Abrechnung zeigt Auslagen, Rückzahlungen und Ausgleiche mit laufendem Saldo.
  2. Der letzte Saldo stimmt mit der Kontaktübersicht überein.
  3. Ist Kopieren nicht möglich, steht „Kopieren nicht möglich. Text bitte manuell kopieren.“
  4. Ältere, nicht protokollierte Zuordnungen sind mit „Zuordnung nicht protokolliert“ gekennzeichnet.
  5. Die Spalte „Empfänger“ zeigt nur den Empfänger (kein „Auslage“, keine Notiz, kein zweites Datum); ein Klick öffnet die Ursprungsbuchung.
  6. Das Häkchen markiert nur die Zeile (nichts wird gespeichert, kein Dialog). Bei einer abgewählten offenen Auslage erscheint daneben die eigene Schaltfläche „Als Geschenk …“, die „Auslage als Geschenk übernehmen“ öffnet (#1347). Ohne Häkchen-Feld steht „–“: Rückzahlungen werden nicht verrechnet, sie gleichen Auslagen aus. Ein ausgegrautes Häkchen hat einen Hover-Hinweis mit dem Grund (bereits ausgeglichen, aus Guthaben entstanden, in dieser Ansicht nicht änderbar). Bei einer Auslage, die ein Kontakt zurückgezahlt hat, steht unter dem Empfänger „Ausgeglichen am TT.MM.JJJJ · Rückzahlung öffnen“ (bei Teilzahlung „Teilweise ausgeglichen am …“). Eine als Geschenk übernommene Auslage zeigt kein Häkchen, ist gedämpft und trägt die Marke „Geschenk“. Zahlt der Kontakt mehr oder weniger als offen, bleibt die Zuordnung (älteste zuerst) wie bisher; „Rest“ und der Monatsstand machen die Differenz sichtbar.
- **Status:** live (Tabelle mit Verrechnen-Häkchen und Monatsstand: Entwurf, private Abnahme offen) — **Verweis:** Y15
- **Ergänzung Spalte „Stand“ (#1477):** live (Nutzerabnahme offen). Ein behaltenes Guthaben („Geschenk erhalten“), das vorher für eine Kategorie vorgemerkt war, wird in der Tabelle von der Rückzahlung abgezogen, aus der es stammt. Die Spalte „Stand“ endet damit wieder beim Saldo des Kontakts.

### C-03a – Rückzahlung gezielt einer Auslage zuordnen
- **Story:** Als Nutzer möchte ich beim Buchen einer Rückzahlung und später wählen, welche Auslagen sie begleicht, damit eine spätere Auslage (z. B. Miete) beglichen wird und nicht automatisch die älteste.
- **Ausgangslage:** Ein Kontakt hat mehrere offene Auslagen und überweist einen Betrag, der nicht zur ältesten passt.
- **Ablauf:**
  1. Ich öffne den Kontakt und tippe „Rückzahlung buchen“.
  2. Das Formular schlägt vor: „älteste offene Auslage zuerst“; „Anteile“ vor dem Speichern lassen sich ändern.
  3. Ich verteile den Betrag auf die gewünschten Auslagen; beim nachträglichen Zuordnen kann ich einen Rest ausdrücklich als Guthaben behalten.
  4. Ich tippe „Speichern“ („Rückzahlung gebucht.“).
  5. Nachträglich wähle ich „Rückzahlung neu zuordnen“ und ändere die Anteile („Rückzahlung neu zugeordnet.“).
  6. Bei einer älteren Rückzahlung übernehme ich zuerst ausdrücklich die bisherige Zuordnung. Bei abgeglichenen Buchungen bestätige ich die reine Zuordnungsänderung.
- **Ergebnis:** Die gewählten Auslagen sind beglichen; Saldo des Kontakts ändert sich nur durch den Betrag, nicht durch die Zuordnung.
- **Abnahmekriterien:**
  1. Zuordnung zu einer einzelnen Auslage ist wählbar, auch zu einer jüngeren.
  2. Die Anteile dürfen die Rückzahlung nicht übersteigen; beim Neuzuordnen bleibt der angezeigte Rest als Kontaktguthaben, auch wenn andere Auslagen offen sind.
  3. Eine Zuordnung über die offene Auslage hinaus wird abgelehnt.
  4. Nachträgliches Neuzuordnen ist rückgängig machbar.
- **Status:** live (Stand 26.11.2026: alle verknüpften Issues erledigt; Nutzerabnahme offen) — **Verweis:** #978
- Fehlt noch: private Abnahme. Die Zuordnungswahl der ursprünglichen Rückzahlung kann auch bereits automatisch verbrauchtes freies Guthaben einer anderen Auslage zuweisen.

### C-03b – Guthaben-Wahl auch nach automatischer Verrechnung
- **Story:** Als Nutzer möchte ich das Guthaben eines Kontakts als zweckgebunden oder Geschenk wählen können, auch wenn es schon automatisch mit einer später angelegten Auslage verrechnet wurde, damit meine Wahl nicht an „nicht mehr verfügbar“ scheitert.
- **Ausgangslage:** Eine Rückzahlung mit Überschuss wurde als freies Guthaben automatisch verrechnet; der Rest ist 0, und die Wahl wird abgelehnt.
- **Ablauf:**
  1. Ich öffne den Kontakt; im Abschnitt „Guthaben verwenden“ steht das Guthaben mit „automatisch verrechnet: …“.
  2. Ich tippe „Guthaben ändern“ (Dialog „Kontaktguthaben verwenden“).
  3. Ich wähle „Als freies Kontaktguthaben behalten“, „Für Kategorie vormerken“ (mit „Kategorie wählen“) oder „Geschenk erhalten (Einnahme)“.
  4. Hat die automatische Verrechnung den Rest aufgebraucht, nimmt die App die benötigten automatisch verrechneten Cent zurück; betroffene Auslagen werden wieder offen. Abgeglichene Buchungen erfordern eine ausdrückliche Bestätigung.
  5. Ich speichere („Guthaben geändert.“).
- **Ergebnis:** Das Guthaben hat die gewählte Verwendung; Kontostände und Vermögen bleiben unverändert, „Zu verteilen“ ändert sich nur bei Geschenk oder Zweckbindung.
- **Abnahmekriterien:**
  1. Die Wahl bleibt nachträglich änderbar, auch bei Rest 0.
  2. Betroffene Auslagen bleiben nach dem Zurücknehmen der Verrechnung korrekt offen oder beglichen.
  3. Ohne Budgetkonto (oder bei Vormerkung ohne Kategorie) meldet das Formular „Bitte ein Budgetkonto und bei Vormerkung eine Kategorie wählen.“
  4. Rückgängig stellt die vorherige Verwendung wieder her.
- **Status:** live (Stand 26.11.2026: alle verknüpften Issues erledigt; Nutzerabnahme offen) — **Verweis:** #978
- Fehlt noch: private Abnahme. „Geschenk an Kontakt“ ist eine eigene Aktion an einer offenen Auslage, keine Guthaben-Wahl. Sie erlässt höchstens den offenen Anteil, behält die Ursprungskategorie und verändert Kontostände und Vermögen nicht. Eine alleinstehende Auslage benötigt eine ausdrücklich gewählte Ausgabenkategorie.

### C-03c – Kontakt-Korrekturen per Betreiber-Befehl
- **Story:** Als Betreiber möchte ich einmalige Korrekturen an Kontakt-Zuordnung und Guthaben-Wahl per Befehl mit Probelauf ausführen, damit ich echte Altdaten sicher bereinige, ohne die App-Oberfläche zu belasten.
- **Ausgangslage:** Bestehende echte Daten haben Zuordnungen, die in der Oberfläche nicht mehr erreichbar sind.
- **Ablauf:**
  1. Ich lege eine Korrekturdatei an (ohne echte Daten im Repo).
  2. Ich starte `migrate-cli contact-allocate --file <json> --dry-run`; der Lauf prüft `adopt`, `reallocate`, `credit` und `waive` ohne Speicherung. Nach einer Zusammenführung kann ich die Ziel-ID oder die alte Kontakt-ID verwenden; historische Buchungs-IDs bleiben erhalten.
  3. Ich prüfe Salden und Vermögen vorher und nachher.
  4. Ich führe den Befehl ohne `--dry-run` aus; erfolgreiche Einträge teilen eine Audit-Gruppe. Abgeglichene betroffene Buchungen benötigen `--unlock` ausschließlich für diese Kontaktentscheidung.
  5. Bei Bedarf nehme ich sie per `undo-group` zurück.
- **Ergebnis:** Kontakt-Zuordnungen sind korrigiert; es gibt einen Audit-Eintrag und eine Rückgängig-Gruppe.
- **Abnahmekriterien:**
  1. `--dry-run` schreibt nichts und zeigt die geplanten Änderungen.
  2. Kontostände und Vermögen sind vor und nach dem Lauf gleich.
  3. `undo-group` stellt den Zustand vor dem Lauf her.
  4. Ein unbekannter oder fremder Kontakt bzw. eine fremde Auslage wird ohne Teilschreibung dieses Eintrags abgelehnt; andere gültige Einträge können angewendet werden (Exitcode 3 bei abgelehnten Einträgen, siehe `docs/ops.md`).
  5. Nach einer Zusammenführung gehören historische Rückzahlungen und Auslagen zur gemeinsamen Kontaktidentität; fremde Kontakte bleiben ausgeschlossen. Bankbetrag, Datum, Konto und Abgleichstatus bleiben auch mit `--unlock` unverändert.
- **Status:** live (Stand 26.11.2026: alle verknüpften Issues erledigt; Nutzerabnahme offen) — **Verweis:** #978
- Fehlt noch: Integration und private Abnahme der Identitätsprüfung im Betreiber-Befehl nach Zusammenführungen. Lokale synthetische Tests ersetzen die private Abnahme nicht.

### C-04 – Kontakte zusammenführen
- **Story:** Als Nutzer möchte ich doppelte Kontakte zusammenführen, damit Salden und Verlauf einer Person an einer Stelle stehen und keine Forderung doppelt oder getrennt auftaucht.
- **Ausgangslage:** Dieselbe Person ist zweimal angelegt (z. B. Kurzname und Vollname).
- **Ablauf:**
  1. Ich öffne „Einstellungen › Kontakte“ (Kontakt-Stammdaten) und wähle beim doppelten Kontakt die Aktion „Zusammenführen“.
  2. Im Dialog „Kontakte zusammenführen“ wähle ich bei „Zusammenführen mit“ den Zielkontakt.
  3. Die App zeigt die „Vorschau der Zusammenführung“ („Zuerst die Vorschau prüfen, dann bestätigen.“).
  4. Ich bestätige; die App meldet „Kontakte zusammengeführt.“
  5. Der Name des Quellkontakts bleibt als Alias; mit „Rückgängig“ lässt sich die Zusammenführung zurücknehmen.
- **Ergebnis:** Ein Kontakt; die ursprünglichen Buchungs-IDs, Beträge und Status bleiben unverändert; nichts wird hart gelöscht.
- **Abnahmekriterien:**
  1. Zusammenführen geht nur nach Vorschau und Bestätigung.
  2. Der Kontakt als Ziel muss ein anderer, nicht archivierter sein („Wähle einen anderen Kontakt als Ziel.“).
  3. Lassen sich die Salden nicht sicher zusammenführen, bricht die App ab: „Die Salden beider Kontakte lassen sich nicht sicher zusammenführen.“ (kein stilles Verrechnen).
  4. Haben sich Daten zwischenzeitlich geändert, verlangt die App eine neue Vorschau.
  5. Rückgängig stellt beide Kontakte mit ihren Salden her.
- **Status:** live (Stand 26.11.2026: alle verknüpften Issues erledigt; Nutzerabnahme offen) — **Verweis:** #871, #869
- Hinweis: Im Code ist ein Dialog bereits vorhanden (PR #1046, „Contact merge: preview, commit, Undo“); #871 und #869 sind offen. Status vor Abnahme klären, ob „geplant“ noch stimmt. Ohne diese Klärung gilt oben der im Code vorgefundene Ablauf.

### C-08 – Verknüpfte Auslage nach Rückfrage korrigieren

- **Story:** Als Nutzer möchte ich eine bereits einer Rückzahlung zugeordnete Auslage korrigieren oder löschen können, ohne Verknüpfungen selbst aufzulösen.
- **Flow:** Opening an outlay allocated by a repayment asks „Verknüpfte Auslage wirklich bearbeiten?“ and gives the repayment dates. Cancel and Escape close the question. „Bearbeitung bestätigen“ opens the form and authorizes the edit in this opening. Deletion has its own confirmation. Allocations that fit are retained. Any released amount becomes credit on the existing repayment, with the newest allocation reduced first.
- **Abnahmekriterien:** Ohne `unlockContactLinked` (Löschen: `unlockLinked`) antwortet die API mit `contact_linked` und ändert nichts. Mit Bestätigung gilt: Summe der Zuordnungen je Auslage höchstens deren Anteil; Kontaktsaldo = Auslagen minus Rückzahlungen; Guthaben + Zuordnungen = Rückzahlung. Der Override (mit Grund) ist im Protokoll gespeichert, und ein Rückgängig stellt Buchung, Zuordnungen und Kategorierückgaben in einem Schritt wieder her.
- **Status:** live (Stand 26.11.2026: alle verknüpften Issues erledigt; Nutzerabnahme offen) — **Verweis:** #1108

### C-09 – Bezahlt für: Anteil mit vorhandenem Guthaben des Kontakts verrechnen

- **Story:** Als Nutzer möchte ich beim Erfassen sehen, dass ein Kontakt seinen Anteil schon vorab bezahlt hat, damit die Zeile nicht so tut, als würde ich auslegen.
- **Ablauf:** In „Bezahlt für“ zeigt jede Anteilszeile eines Kontakts mit Guthaben, wie viel Guthaben er hat und was danach übrig ist. Deckt das Guthaben den Anteil, steht „Bereits beglichen“ und die Zeile „Kategorie trägt …“ nennt den Betrag ohne den beglichenen Anteil. Deckt es nur einen Teil, steht, wie viel verrechnet wird und dass der Rest bis zur Rückzahlung offen bleibt. Ohne Guthaben bleibt der bisherige Text. Das Guthaben gilt zum Buchungsdatum und für die gewählte Kategorie; mehrere Anteile desselben Kontakts verbrauchen es nacheinander, nie doppelt.
- **Abnahmekriterien:** Die Verrechnung selbst läuft wie bisher beim Speichern in derselben Änderungsgruppe, ohne Geldbewegung: Kontaktsaldo vorher = nachher minus Anteil, Guthaben + Zuordnungen = Rückzahlung, die Konten ändern sich nur um den Einkauf; ein Rückgängig stellt Buchung und Verrechnung gemeinsam wieder her. Beim Bearbeiten einer bestehenden Buchung erscheint der Hinweis noch nicht.
- **Status:** live (Stand 26.11.2026: alle verknüpften Issues erledigt; Nutzerabnahme offen) — **Verweis:** #1147. Erster Teil: Anzeige mit vorher/nachher und Texte je Fall; die Verrechnung war schon vorhanden und ist nun durch API-Tests mit synthetischen Beträgen abgesichert. Offen: Auswahl „nicht verrechnen“ pro Anteil, Hinweis beim Bearbeiten, Browser-Abnahme. Keine Live-Abnahme behauptet.

**Delivery update (#1147).** In new shared purchases, each contact share with eligible credit has a checked “Mit Guthaben verrechnen” option. Clearing it keeps the credit available and leaves that share open. A later share can use the retained credit. The preview shows eligible credit before and after the choice and respects reservations already saved for later dates. Saving and Undo use the same booking group. The choice is made during capture. Editing a previously saved purchase keeps its recorded offset.

### C-10 – Zahlung eines Kontakts per Abhakliste aufteilen

- **Story:** Als Nutzer möchte ich eine Sammelüberweisung eines Kontakts beim Erfassen auf seine offenen Posten verteilen, damit ich sie nicht von Hand aufteilen muss und Auslagen, Beiträge und Rest sauber verbucht sind.
- **Ausgangslage:** Ein Kontakt überweist einen Betrag, der mehrere Dinge deckt (z. B. 845,00 € = Mietanteil 800,00 € + Abo 19,99 € + Auslage 25,01 €, synthetisches Beispiel).
- **Ablauf:**
  1. In „Buchung erfassen“ wähle ich „Einnahme“, Betrag, Konto, Datum und bei der Zeile „Rückzahlung von Kontakt“ den Kontakt. Dieselbe Liste erscheint auch, wenn ich stattdessen einen Empfänger/Zahler wähle, der zu einem Kontakt gehört; der eingegebene Name bleibt als Empfänger der Buchung.
  2. Unter den Zeilen erscheint eine Liste: Kopfzeile „Erhalten“ mit dem Betrag, je offenem Posten eine Zeile mit Häkchen (erwartete Beiträge des Kontakts mit „→ Kategorie“, danach offene Auslagen, älteste zuerst; Auslagen vorab angehakt, von den Beiträgen der erste; weitere Beiträge lassen sich dazu anhaken, jeder bekommt einen eigenen Teil und eine eigene Verknüpfung; ein Beitrag ohne Ziel steht ausgegraut; je Zeile zeigt „davon“, was angerechnet wird) offene Guthaben des Kontakts als eigene Zeilen „Guthaben“ mit negativem Betrag (vorab angehakt; ein Guthaben, das sich nicht auf bestehende Auslagen anrechnen lässt, z. B. mit Kategorie vorgemerkt, steht ausgegraut) und die Fußzeile „Rest“, die bei jedem Häkchen mitrechnet.
  3. Rest 0,00 €: alles angehakt ist beglichen. Rest unter 0: „bleibt offen bis nächsten Monat“ (Vorgabe) oder „schenken“. Rest über 0: „als Guthaben für nächsten Monat stehen lassen“ (Vorgabe) oder „als Geschenk an mich buchen“ (Einnahmeart Geschenke).
  4. „Speichern“ rechnet angehakte Guthaben zuerst auf die angehakten Auslagen an (bestehende Zuordnung der Rückzahlung, gleiche Änderungsgruppe), danach bucht es eine Buchung mit den passenden Teilen: Kategorie-Einnahmen der Beiträge, Rückzahlung der Auslagen und, je nach Wahl, Guthaben oder Geschenk; eine Kürzung trifft zuerst die Auslagen (jüngste zuletzt), erst danach die Beiträge.
- **Ergebnis:** Eine Buchung, eine Änderungsgruppe; „Rückgängig“ stellt Kontoblatt, Guthaben, Salden und Verknüpfungen exakt wieder her.
- **Abnahmekriterien:**
  1. 845,00 € bei Auslage 25,01 € und Beiträgen 800,00 € + 19,99 €: drei Zeilen, Rest 0,00 €, Teile ergeben 84500 Cent, Kontaktsaldo 0.
  2. 830,00 € alles angehakt: Rest −15,00 €; „bleibt offen“ lässt genau 15,00 € als Forderung offen, „schenken“ gleicht sie über den vorhandenen Geschenk-Weg aus.
  3. 860,00 € alles angehakt: Rest +15,00 €; „Guthaben“ erhöht das Kontaktguthaben um 15,00 €, „Geschenk an mich“ bucht 15,00 € als Einnahmeart Geschenke.
  4. Die Liste ist mit Tastatur bedienbar (Leertaste), Zeilen sind mindestens 44 px hoch.
  5. Auslage 300 und Guthaben 100: „Rest“ ist bei 200 erhalten 0,00 €, der Kontaktsaldo danach 0, das Guthaben verbraucht; „Rückgängig“ stellt Guthaben und offene Auslage wieder her.
  6. Hat der Kontakt keine offenen Posten, erscheint keine Liste und die Buchung läuft wie bisher.
  7. Zwei Beiträge in einer Zahlung (81.999 Cent = 80.000 + 1.999): zwei Teile, beide Verknüpfungen „erhalten“; jede Zeile zeigt nur ihren eigenen Teil, nie den Gesamtbetrag doppelt (Einnahmen des Monats, Plangenauigkeit, Prognose). Zu wenig bezahlt: der letzte Beitrag steht „abweichend“. „Rückgängig“ und Löschen der Buchung lösen beide Verknüpfungen.
  8. Neu aufteilen (#1336): Bei einer vorhandenen Einnahme eines Kontakts (Empfänger gehört zum Kontakt) bietet das Bearbeiten „Neu aufteilen“ an. Die Liste zeigt nur Beiträge, die eigenen Verknüpfungen sind angehakt; gespeichert wird nur, wenn die Auswahl den ganzen Betrag deckt (Rest 0,00 €). Betrag, Konto und Datum bleiben; Teile und Verknüpfungen ersetzt eine Änderungsgruppe, „Rückgängig“ stellt beides her. Geprüfte (gesperrte) und schon abgerechnete Buchungen (Auslagen zurückgezahlt) bleiben nach den üblichen Bearbeitungsregeln gesperrt.
- **Status:** live (Stand 26.11.2026: alle verknüpften Issues erledigt; Nutzerabnahme offen) — **Verweis:** #1322, #1336

- **Ergänzung Kontaktliste (#1354):** live mit Train 23 (Nutzerabnahme offen). Keine Bank-Sync-Kachel und kein Hinweis zur EUR-Führung mehr; die Tabelle liegt auf einer weißen Karte, der Stift steht neben dem Namen und die Saldo-Spalte ist rechtsbündig.

## Fester Euro-Anteil eines Kontakts an einer wiederkehrenden Zahlung

Als Nutzer will ich bei einer wiederkehrenden Zahlung statt eines Prozentanteils einen festen Euro-Betrag als Anteil eines Kontakts eintragen, damit eine Auslage wie „der Kontakt trägt immer 800,00 €“ stimmt, auch wenn sich der Betrag der Zahlung ändert.

- **Ablauf:** Im Formular der Zahlung steht neben dem Kontakt ein Umschalter „%“ / „€“. In „€“ gibt man einen Betrag ein (deutsches Format), gespeichert wird er in Cent; in „%“ gilt wie bisher der Prozentanteil. Eine bestehende Zahlung mit festem Betrag öffnet in „€“.
- **Regeln:**
  1. Ein fester Anteil braucht einen Kontakt und muss mindestens 0,01 € sein.
  2. Ist er größer als der Betrag eines Termins, übernimmt der Kontakt höchstens den ganzen Betrag dieses Termins.
  3. Fester Betrag und Prozentanteil schließen einander aus: wer einen festen Betrag speichert, hat 0 %; wer wieder Prozent speichert, verliert den festen Betrag.
  4. Nach dem Speichern werden die künftigen offenen Termine neu geplant (Anteil je Termin); vergangene, zugeordnete oder gestrichene Termine bleiben unverändert.
  5. Die Zahlungsansicht zeigt „Anteil <Kontakt>: 800,00 €“ bzw. „… 44 %“.
- **Status:** live mit Train 24 (Nutzerabnahme offen) — **Verweis:** Review 26.11

- Kontaktanteile werden nur in Euro erfasst; Rechnen im Feld (z. B. 1809,61/2) ersetzt Prozente (Owner 26.11.2026). Eine ältere Zahlung mit Prozentanteil zeigt im Formular den Euro-Gegenwert der aktuellen Version; Speichern wandelt sie in Euro um.

- **Kontaktdetail › „Guthaben verwenden“ (#1380):** Es erscheinen nur offene Guthaben (verfügbarer Betrag über 0); verrechnete stehen eingeklappt unter „Verrechnete Guthaben (N)“. — **Status:** live mit Train 25 (Nutzerabnahme offen) — **Verweis:** #1380

- **Kontakt-Tabelle am Handy (#1393):** Jede Zeile zeigt „Art · Empfänger“ und den Betrag, darunter „Datum · Zweck · Notiz“ und den Stand, darunter den Status (nur wenn es einen gibt); der Haken steht rechts. Nichts überlappt. — **Status:** live (Nutzerabnahme offen) — **Verweis:** #1393
- **Kontakt-Report neueste zuerst:** Im Kontakt-Report stehen die Monate und Buchungen mit der neuesten oben; der Stand je Zeile bleibt der Stand nach dieser Buchung. „Vergangene Buchungen“ beginnt auf Seite 1 mit der jüngsten Vergangenheit. — **Status:** live (Nutzerabnahme offen) — **Verweis:** #1393

## Kontakt in einem Schritt ausgleichen

Als Nutzer will ich eine Sammelüberweisung eines Kontakts (Mietanteil plus gemeinsame Einkäufe bis zu einem Datum) in einem Schritt abhaken und dem Kontakt eine Liste der offenen Beträge schicken können, damit nichts einzeln angehakt werden muss und keine kleinen Reste ungewollt offen bleiben.

- **Ablauf:**
  1. In der Abhakliste einer Zahlung des Kontakts steht oben „Ausgleichsdatum“ (Voreinstellung: Zahlungsdatum) und die Schaltfläche „Alles bis <Datum> ausgleichen“. Sie hakt alle offenen Auslagen bis einschließlich dieses Datums an und nimmt spätere heraus. Die Zeile „Ausgewählt (von … erhalten)“ zeigt die angehakte Summe neben dem erhaltenen Betrag.
  2. Bleibt bei einer Auslage ein Rest, kann man je Rest „als Geschenk übernehmen“ ankreuzen; ohne Haken bleibt der Rest offen. „schenken“ für alle Reste gibt es weiter. Ein Überschuss bleibt wie bisher als Guthaben stehen.
  3. Im Kontaktdetail zeigt „Offen seit letztem Ausgleich“ die offenen Auslagen (Datum, Empfänger/Notiz, Anteil des Kontakts), die nutzbaren Guthaben und die fälligen erwarteten Beiträge mit der Gesamtsumme. „Text kopieren“ legt eine einfache deutsche Liste in die Zwischenablage. Der Bereich ändert nichts.
  4. Im Buchungsformular bietet jede Kategorie-Zeile einer Ausgabe „50/50 mit Kontakt“: Der Kontakt (zuletzt verwendeter, sonst auswählen) trägt die abgerundete Hälfte, der ungerade Cent bleibt beim Nutzer.
- **Regeln:**
  1. Reste werden nur für ausgewählte Auslagen mit Kategorie erlassen; alle Schritte einer Zahlung sind eine Änderungsgruppe, ein „Rückgängig“ nimmt alles zurück.
  2. Beträge in Cent, keine Rundung außer dem ungeraden Cent bei 50/50.
- **Status:** live (Nutzerabnahme offen) — **Verweis:** #1322

## Vorgestreckt: Zweck und Monatsübersicht

Als Nutzer will ich, dass meine Kategorie-Auswertungen nur meinen eigenen Anteil zeigen, wenn ich etwas für einen Kontakt auslege, und sehen, wie viel ich pro Monat und wofür vorstrecke, damit ich weiß, was mich der Kontakt „kostet“ und wie schnell das Geld zurückkommt.

- **Ablauf:**
  1. „50/50 mit Kontakt“ (ergänzt Schritt 4 oben): Die Hälfte des Kontakts wird in der Kategorie „Auslagen“ gebucht, mit der Ursprungskategorie als „Zweck“; die größere Hälfte (ungerader Cent) bleibt in der Ursprungskategorie. Gibt es keine Kategorie „Auslagen“, fehlt die Schaltfläche. Ändert man danach die Kategorie der Zeile, folgt der Zweck.
  2. Bei jeder Zeile „Für Kontakt auslegen“ und bei jedem Kontaktanteil in „Auslagen“ gibt es das optionale Feld „Zweck“ (nur Ausgabenkategorien). Der Zweck ändert keinen Saldo und keine Verrechnung; ohne Zweck steht „ohne Zweck“ im Bericht.
  3. Im Kontaktdetail zeigt „Vorgestreckt pro Monat“ die letzten 12 Monate (neuester zuerst): vorgestreckt (mit Aufteilung nach Zweck), zurückgezahlt (mit dem als Geschenk übernommenen Teil darunter, wenn es einen gibt) und offen am Monatsende. Monate ohne Bewegung und ohne offenen Betrag fehlen. Darunter stehen die durchschnittliche Dauer bis zum vollständigen Ausgleich und der Höchststand offen.
- **Regeln:**
  1. Ein Zweck ist nur bei einer Teilbuchung in der Kategorie „Auslagen“ erlaubt und muss eine Ausgabenkategorie sein; vorhandene Buchungen haben keinen Zweck. Ein alter Kontaktanteil, der in seiner Ausgabenkategorie geblieben ist, zählt mit dieser Kategorie als Zweck.
  2. „Zurückgezahlt“ zählt am Tag der Zahlung; Guthaben, das eine spätere Auslage deckt, zählt am Tag dieser Auslage. Geschenke („Geschenk an Kontakt“) gelten als ausgeglichen, aber nicht als zurückgezahlt.
  3. Beträge in Cent; der Bericht liest nur und ändert nichts.
- **Status:** live (Nutzerabnahme offen) — **Verweis:** #1322, #1393

## Kontaktbuchungen brauchen Empfänger und Notiz (#1401)

Als Nutzer will ich, dass jede Kontaktbewegung einen Empfänger und eine Notiz trägt, damit der Kontoauszug eines Kontakts ohne Nachfragen lesbar ist.

- **Ablauf:**
  1. Speichere ich eine Buchung mit Kontaktanteil, verlangt die App einen Empfänger und eine Notiz (Buchungsnotiz oder Notiz des Anteils); sonst steht „Kontakt-Buchungen brauchen Empfänger und Notiz.“ und nichts wird gespeichert.
  2. Den Empfänger einer bereits mit einer Rückzahlung verknüpften Auslage kann ich ändern, ohne die Verknüpfung zu lösen; Betrag und Teilbeträge bleiben gesperrt.
  3. In der Kontakttabelle zeigt eine Bewegung ab 01.10.2026 mit echtem Geld ohne Empfänger oder ohne Notiz einen leisen Hinweis „Empfänger fehlt“ bzw. „Notiz fehlt“. Ältere Bewegungen sind ausgenommen.
  4. In „Prüfen“ steht der Abschnitt „Kontakt-Buchungen ohne Empfänger oder Notiz“ mit einer Zeile je Bewegung und dem Link „Buchung öffnen“. Die App rät nichts.
  5. Interne Nullbuchungen zeigen statt „Ohne Empfänger“ die Art: „Vormerkung“, „Geschenk“ oder „Verrechnung“.
- **Regeln:** Die Pflicht gilt nur für Eingaben des Nutzers; Bankabruf, Import, Betreiber-Werkzeuge und die internen Nullbuchungen (Guthaben vormerken, Geschenk, Ausgleich) sind ausgenommen.
- **Status:** live (Nutzerabnahme offen) — **Verweis:** #1401

## Kontakt-Auszug: Erledigtes, Vormerkungen, Vorschlag, Vorauszahlung (#1403)

Als Nutzer will ich im Kontakt-Auszug auf einen Blick sehen, was offen ist, und Rückzahlungen mit Vorschlag zuordnen, auch wenn jemand im Voraus zahlt.

- **Ablauf:**
  1. Jede Auslage zeigt ihren Stand: „offen“, „teilweise bezahlt 8,00 € · Rest 2,25 €“ oder „erledigt 04.12.“ (der Link öffnet die Rückzahlung). Beim Darüberfahren stehen die Rückzahlungen mit Datum und Betrag.
  2. Im Kontaktdetail sind erledigte Auslagen und Rückzahlungen, die nur solche Auslagen ausgleichen und kein Guthaben hinterlassen, standardmäßig ausgeblendet; „Erledigte zeigen“ blendet sie ein. Saldo, laufender Stand und Monatsstände rechnen immer über den ganzen Auszug, der Kopiertext folgt der Anzeige.
  3. Eine Vormerkung („Guthaben für Kategorie vormerken“) steht als eine Zeile „Guthaben vorgemerkt für <Kategorie>“ (Betrag einmal), bei Umwidmung „umgewidmet für <Kategorie>“. Der Saldo ändert sich nicht.
  4. Gleiche Bewegungen (Kontakt, Datum, Betrag, Empfänger) ab 01.10.2026 zeigen leise „mögliche Doppelbuchung“ und stehen in „Prüfen“; nichts wird blockiert.
  5. Beim Buchen einer Rückzahlung (neues Feld „Notiz“) und im Dialog „Rückzahlung neu zuordnen“ schlägt die App Auslagen vor: gleicher Betrag, dann Stichwort (Wort ab 4 Buchstaben), dann nächstes Datum (bis 7 Tage), sonst ältester offener Posten; je Auslage steht der Grund. „Vorschlag übernehmen“ setzt ihn zurück. Gespeichert wird erst mit „Speichern“.
  6. „Als Vorauszahlung vormerken“ (Monat, Standard nächster Monat; Betrag leer = ganze Rückzahlung) hält den Betrag als Guthaben; er gleicht keine Auslage vor dem Monat aus und wird ab dem Monatsanfang automatisch verrechnet. Dasselbe geht später unter „Guthaben verwenden“ → „Vorauszahlung für einen Monat“. Die Zeile heißt „Vorauszahlung Dezember 2026“, der Bericht zeigt „Vorauszahlung:“ als eigene Fußzeile.
- **Regeln:** Alles unter 1–4 ist reine Anzeige. Der Vorschlag ändert nichts ohne Bestätigung (`settleContact` und die Verrechnungsregeln bleiben). Die Vorauszahlung liegt im bestehenden Guthaben-Eintrag (optionales Feld); Daten ohne dieses Feld rechnen byte-identisch wie vorher. Geldlogik (Punkt 6) bleibt bis zur Durchsicht offen.
- **Status:** live (Nutzerabnahme offen) — **Verweis:** #1403, #1402

## Kontakt-Auszug rechnet nachvollziehbar (#1405)

Als Nutzer will ich im Kontakt-Auszug jede Zahl aus den sichtbaren Zeilen nachrechnen können, auch wenn Geschenke im Spiel sind.

- **Ablauf:**
  1. Unter dem Saldo steht eine leise Zeile „Positiv: <Name> schuldet dir · Negativ: du schuldest <Name>“.
  2. Eine als Geschenk übernommene Auslage steht einmal da: der Rest bleibt in „Ausgelegt“, der geschenkte Teil steht in der eigenen Spalte „Geschenk“. Ein Geschenk vom Kontakt (Guthaben behalten) steht einmal als „Geschenk erhalten“ in der Spalte „Geschenk“. Geschenke verändern den Stand nie.
  3. Die Fußzeile zeigt „Geschenkt:“ und „Geschenk erhalten:“, nur wenn sie nicht null sind.
  4. Am Anfang der aktuellen Abrechnung steht „Eröffnungssaldo <Datum>: <Betrag>“ mit Notiz und Link zur Abschlussbuchung; jeder Monat beginnt mit „Übertrag <Vormonat>: <Betrag>“. Eröffnung + Σ Ausgelegt − Σ Zurück ergibt den angezeigten Stand.
- **Regeln:** Reine Anzeige, Salden und Verrechnung bleiben unverändert. Wird ein Geschenk später als die Auslage beschlossen, zeigt die Tabelle es ab der Auslage; nur in der Zwischenzeit weicht der Stand vom Buchungsstand ab. Ausgeblendete erledigte Zeilen ergeben zusammen genau 0 (eine Auslage bleibt sichtbar, solange eine Rückzahlung, Gutschrift oder ein Geschenk dazu sichtbar ist; eine Rückzahlung mit Restguthaben bleibt sichtbar); nur zwischen Auslage und Rückzahlung eines ausgeblendeten Paars weichen die sichtbaren Zeilen vom Stand ab. Eine Vormerkung hat keine Geldspalten, der Betrag steht im Text. Der Kopiertext folgt derselben Struktur.
- **Status:** live (Nutzerabnahme offen) — **Verweis:** #1405

## Kontakt-Detail: nach Händler, Summen, Stichtag, Export (#1407)

Als Nutzer will ich im Kontakt-Detail sehen, wofür ich wie viel ausgelegt habe, die Summen zu einem Stichtag prüfen und die Liste kopieren, um sie dem Kontakt zu schicken.

- **Ablauf:**
  1. Über der Tabelle wechselt „Chronologisch | Nach Händler“ die Ansicht (wird je Gerät gemerkt). „Nach Händler“ zeigt eine Zeile je Empfänger mit Anzahl und den Summen Ausgelegt, Zurück, Geschenk, nach Ausgelegt absteigend sortiert; Aufklappen zeigt die einzelnen Buchungen mit Notiz. Interne Zeilen stehen unter ihrer Art, Rückzahlungen unter dem Namen des Kontakts. „Erledigte zeigen“ gilt auch hier.
  2. Unter beiden Ansichten stehen die Summen: Σ Ausgelegt, Σ Zurück, Σ offene Forderungen, Vorauszahlungen, Geschenkt und Geschenk erhalten (nur wenn nicht null) und Saldo.
  3. „Stand am“ (Standard heute) rechnet Zeilen, Summen und Saldo zu diesem Tag; spätere Bewegungen zählen nicht.
  4. „In Zwischenablage kopieren“ kopiert je Zeile `* <Posten> (TT.MM.JJJJ), <Betrag>` (Händler und Notiz, Ausgelegt positiv, Zurück negativ, z. B. `1.234,56` und `-800,00`), Geschenke mit dem Zusatz „ (Geschenk)“ ohne Einfluss auf die Summe, am Ende `Summe: <Saldo>`. Der Text folgt Ansicht, Stichtag und „Erledigte zeigen“; Vormerkungen (kein Geld) fehlen.
- **Regeln:** Reine Anzeige, keine Buchung aus dem Bericht. Summen und Export kommen aus demselben Zeilenmodell wie die Tabelle; der Stichtag nutzt den bestehenden Parameter `asOf` des Kontoauszugs. „Abschnitt kopieren“ an den Tabellen bleibt unverändert.
- **Status:** geplant (PR offen, Durchsicht ausstehend) — **Verweis:** #1407

## Guthaben-Entscheidung auffindbar, Null-Summen-Buchung, abgelehnte Offline-Änderung (#1445)

Als Nutzer will ich das Guthaben aus einer Rückzahlung direkt dort ändern, wo ich es sehe, eine Umwidmung auch im Buchungsdialog erfassen und eine abgelehnte Änderung nicht übersehen.

- **Ablauf:**
  1. Eine Rückzahlung mit Guthaben („deckt … + Guthaben …“) zeigt in ihrer Zeile das Symbol „Guthaben verwenden“ (neben „Zuordnung ändern“); es öffnet den bestehenden Dialog „Kontaktguthaben verwenden“ (frei, Kategorie, Geschenk, Vorauszahlung) für genau dieses Guthaben.
  2. Der Buchungsdialog speichert eine Buchung mit Summe 0, wenn sie in mindestens zwei Zeilen ungleich 0 aufgeteilt ist, die sich aufheben. Mit Kontakt-Anteil steht darunter: „Summe 0: Diese Buchung bindet ältere Buchungen dieses Kontakts; deren Beträge lassen sich danach nicht mehr ändern.“ Eine Summe 0 ohne Aufteilung bleibt abgelehnt.
  3. Die Meldung „Auslage ist durch einen Ausgleich … gebunden“ nennt beide Wege: den Ausgleich rückgängig machen oder das Guthaben auf der Kontaktseite unter „Guthaben verwenden“ ändern.
  4. „n offline gespeichert“ nennt abgelehnte Änderungen („· 1 abgelehnt“) und führt zur Liste der nicht gesendeten Änderungen, die jetzt auf jeder Seite steht, solange etwas wartet; dort lässt sich die Änderung verwerfen.
- **Regeln:** Keine neue Geldlogik: Server und Ledger nahmen Null-Summen-Buchungen schon an, die Bindung älterer Buchungen (`assertNoLaterWriteOff`) bleibt. Entscheidung Fabian 15.12.2026: Null-Summen-Buchungen im Buchungsdialog erlauben.
- **Status:** live (Nutzerabnahme offen) — **Verweis:** #1445

## Ausgleich direkt im Kontakt-Auszug (#1463)

Als Nutzer will ich nach einer Zahlung eines Kontakts im Kontakt-Auszug sehen, ob alles ausgeglichen ist, und sonst dort entscheiden, was mit dem Rest geschieht, ohne eine eigene Maske zu öffnen.

- **Ablauf:**
  1. Im Kontaktdetail steht unter den Schaltflächen der Bereich „Ausgleich“. Ist nichts offen und kein Guthaben da, steht dort „Alles ausgeglichen seit der Zahlung vom <Datum>.“
  2. Ist etwas offen, steht dort „Offene Auslagen von <Name>: <Betrag>.“ (die Summe der offenen Auslagen, ein Guthaben steht getrennt im Saldo) bzw. nach einer Zahlung, die nicht gereicht hat, „Nach der Zahlung vom <Datum> fehlen <Betrag>.“, darunter die offenen Auslagen (neueste zuerst) mit Datum, Empfänger und Notiz, offenem Betrag und der Summe „Gesamt offen“.
  3. Jede offene Auslage hat einen Haken. „Auswahl schenken · <Betrag>“ übernimmt die angehakten Reste als Geschenk; sind alle angehakt, heißt die Schaltfläche „Alles erlassen · <Betrag>“. Was nicht angehakt ist, bleibt offen. Für Auslagen aus der Kategorie „Auslagen“ wählt man einmal die „Kategorie für das Geschenk“ (vorbelegt mit einer Kategorie, die „Geschenk“ im Namen trägt).
  4. Hat der Kontakt mehr gezahlt, als offen war, steht dort „<Name> hat <Betrag> mehr gezahlt, als offen war.“ Der Betrag bleibt als Guthaben stehen und wird mit der nächsten Auslage verrechnet; „Stattdessen als Geschenk von <Name> annehmen“ übernimmt ihn als Einnahme ins Budget.
  5. Eine eingegangene Zahlung, die noch als einfache Einnahme ohne Kategorie gebucht ist (z. B. aus dem Bankabruf) und deren Empfänger oder Bankname den Namen oder einen Zweitnamen des Kontakts trägt, wird oben angeboten: „Zahlung vom <Datum> über <Betrag> ist noch keinem Kontakt zugeordnet.“ mit „Als Rückzahlung von <Name> zuordnen“.
- **Regeln:**
  1. Eine Zahlung ab 01.12.2026 gleicht ohne eigene Auswahl die neueste offene Auslage zuerst aus; nach einer zu kleinen Zahlung bleibt die älteste Schuld offen. Frühere Zahlungen behalten die Reihenfolge „älteste zuerst“. Eine gespeicherte Zuordnung wird nie geändert.
  2. Angeboten werden nur Zahlungen der letzten 92 Tage; zugeordnet wird nie ohne Klick. Betrag, Datum und Konto der Bankbuchung bleiben gleich.
  3. Mehrere Geschenke aus dem Bereich sind eine Änderung; „Rückgängig“ nimmt alle zurück. Ein Geschenk ändert keinen Kontostand; es wird als Ausgabe in der gewählten bzw. ursprünglichen Kategorie gebucht.
  4. Der Bereich erscheint nur zum heutigen Stand, nicht bei einem früheren „Stand am“.
- **Status:** live (Nutzerabnahme offen) — **Verweis:** #1463
