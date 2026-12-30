# User-Stories – Plan (Budget)

Bereich: Plan (`/plan/monat`, `/plan/jahr`, `/plan/erwartet`, `/plan/sparziele`, `/plan/prognose`) und Einstellungen › Kategorien. Status und Verweise wie in `docs/USER-STORIES.md`.

### P-01 – Vier Werte je Kategorie
- **Story:** Als Nutzer möchte ich je Kategorie Zugewiesen, Aktivität und Verfügbar sowie oben Zu verteilen sehen, damit ich jeden Euro einer Aufgabe zuordne und sofort erkenne, wo Geld fehlt.
- **Ausgangslage:** Ich plane einen Monat oder prüfe, wie viel in einer Kategorie noch übrig ist.
- **Ablauf:**
  1. Ich öffne „Plan › Monat“ (`/plan/monat`); der aktuelle Monat ist gewählt.
  2. Ich lese „Zu verteilen“ im Kopf und in jeder Kategoriezeile „Zugewiesen“, „Aktivität“, „Verfügbar“.
  3. Ich wechsle den Monat mit dem Monatswähler; Verfügbar enthält den Übertrag aus dem Vormonat.
  4. Ich tippe eine Kategorie an. Der Plan-Inspektor öffnet sich mit Zugewiesen, Aktivität, Übertrag und Ziel.
  5. Ich ändere „Zugewiesen“ und bestätige mit „Zuweisen“ (Enter). „Zu verteilen“ und „Verfügbar“ ändern sich sofort.
  6. Ich öffne die Einnahmen-Details und kehre über den Browser oder „Zurück zum Monat“ zum selben Monat zurück.
- **Ergebnis:** Die Zuweisung ist gespeichert; Summen im Kopf, in Gruppen und im Inspektor stimmen neu. „Rückgängig“ nimmt sie zurück.
- **Abnahmekriterien:**
  1. Jede Zeile zeigt Zugewiesen, Aktivität, Verfügbar; die Summe je Gruppe und im Kopf stimmt auf den Cent.
  2. Ein Übertrag in den Folgemonat ist sichtbar.
  3. Weise ich mehr zu, als zu verteilen ist, steht „Zu viel zugewiesen“ in Rot.
  4. Ein ungültiger Betrag wird mit „Das lässt sich nicht als Betrag lesen.“ abgelehnt.
  5. „Rückgängig“ stellt den alten Wert wieder her.
  6. Nach beiden Rückwegen bleiben Position, Größe, Hintergrund und Rahmen von „Zu verteilen“ und dem Einnahmenblock unverändert, hell und dunkel auf Desktop und Telefon. Auch die Einnahmen-Detailseite verwendet durchgehend den Redesign-Kopf und dessen Abstände. Der Einnahmenblock bleibt am Desktop rechtsbündig; am Telefon bleibt er ausgeblendet und über die Maßkette erreichbar.
- **Status:** live; Rückweg-Korrektur #1110 im PR #1114, visuelle Detailseiten-Erwartung migriert; CI und Live-Abnahme offen — **Verweis:** Y07, #1110

### P-02 – Kategorien, Gruppen und Klassen pflegen
- **Story:** Als Nutzer möchte ich Kategorien und Gruppen anlegen, ordnen und als Bedarf, Wunsch oder Zukunft einstufen, damit die 50/30/20-Sicht in Plan und Reports meine echte Ausgabenstruktur zeigt.
- **Ausgangslage:** Eine neue Ausgabenart kommt dazu oder eine Kategorie ist falsch eingestuft.
- **Ablauf:**
  1. Ich öffne „Einstellungen › Kategorien“ (`/einstellungen/kategorien`).
  2. Ich wähle „Gruppe anlegen“ und gebe den Namen ein, danach „Kategorie anlegen“ mit „Name“ und „Gruppe“.
  3. Im Feld „Klasse“ wähle ich Bedarf, Wunsch oder Zukunft.
  4. Ich verschiebe Kategorien mit den Pfeilen; „Reihenfolge gespeichert.“ erscheint.
  5. Ich öffne „Plan › Monat“ und sehe die Kategorie in der Gruppe; die Ansicht „Klassen“ gruppiert nach Klasse.
  6. Beim Buchen wähle ich alternativ „Neue Kategorie …“ direkt im Kategorie-Wähler, gebe Name und Gruppe im bestehenden Formular ein und speichere. Die neue Kategorie ist danach ausgewählt.
- **Ergebnis:** Struktur und Klasse sind gespeichert und wirken in Plan, Buchungs-Kategorien und Reports (z. B. 50/30/20).
- **Abnahmekriterien:**
  1. Eine neue Kategorie erscheint in Plan und im Kategorie-Auswahlfeld.
  2. Eine Änderung der Klasse verschiebt die Kategorie in die richtige Klassenzeile.
  3. Ohne Gruppe meldet die Seite „Noch keine Gruppen. Lege zuerst eine Gruppe an.“
  4. Ungespeicherte Änderungen werden beim Schließen mit einer Rückfrage geschützt.
  5. Bestehende Buchungen bleiben der Kategorie zugeordnet.
  6. Im Buchungsdialog, bei der Inline-Kategorieänderung und unter Prüfen öffnet „Neue Kategorie …“ dasselbe Formular. Doppelte Namen werden mit „Dieser Name wird schon verwendet.“ abgelehnt.
  7. „Rückgängig“ entfernt eine neu angelegte, noch unbenutzte Kategorie; ein offener Buchungsentwurf verliert dabei die entfernte Auswahl. Das Anlegen allein verändert keine Geldwerte.
- **Status:** live (Stand 26.11.2026: alle verknüpften Issues erledigt; Nutzerabnahme offen) — **Verweis:** Y06, #1104

### P-03 – Kategoriestruktur wie im Vorsystem
- **Story:** Als Nutzer möchte ich Gruppen und Kategorien wie in meiner früheren YNAB-Struktur wiederfinden (Reihenfolge, Einzelkategorien statt Sammelkategorien, versteckte Kategorien), damit ich mich nicht neu einarbeiten muss und alte Gewohnheiten weiter gelten.
- **Ausgangslage:** Die Struktur wurde bei der Übernahme am 02.10. zusammengelegt und passt nicht zu meiner Denkweise.
- **Ablauf:** Über das vorhandene Betreiber-Werkzeug `restructure`, nicht in der Oberfläche auslösbar (Prüfschritte: `docs/ops.md`, Abschnitt 12.6.2):
  1. Die Zuordnung je Teilbuchung und Monatszuweisung wird privat vorbereitet.
  2. Vorschau und Anwendung auf einer Datenbankkopie prüfen Salden, „Zu verteilen“ je betroffenem Monat samt Folgemonat und Vermögen; ein Rückgängig-Probelauf stellt den Ausgangszustand wieder her.
  3. Ich gebe den Lauf frei; vorher wird gesichert.
  4. Das Betreiber-Werkzeug spielt die neue Struktur live ein.
  5. Ich öffne „Plan › Monat“ und prüfe Gruppen und Reihenfolge.
- **Ergebnis:** Kategorien und Buchungen sind neu zugeordnet; Summen sind unverändert.
- **Abnahmekriterien:**
  1. Gruppen und Reihenfolge entsprechen der vereinbarten Vorlage.
  2. Salden, „Zu verteilen“ und Vermögen sind vor und nach dem Lauf identisch.
  3. Keine Buchung geht verloren; jede ist weiter einer Kategorie zugeordnet.
  4. Versteckte Kategorien erscheinen nicht im Plan, ihre Buchungen bleiben in den Konten sichtbar.
  5. Sparziele und Investieren stehen in der vereinbarten gemeinsamen Gruppe; bestehende Zielverknüpfungen bleiben erhalten.
- **Status:** live (Stand 26.11.2026: alle verknüpften Issues erledigt; Nutzerabnahme offen) — **Verweis:** #969
- Fehlt noch: private Zuordnung, Probelauf auf der echten Datenbankkopie, Freigabe des konkreten Plans, Sicherung, Live-Lauf und Abnahme. Der synthetische Test ersetzt diese Schritte nicht.

### P-04 – Vorschläge und „Leere füllen“
- **Story:** Als Nutzer möchte ich blasse Vorschläge (Ziel, Median) und „Leere füllen“ nutzen, damit ich den Monat mit wenigen Klicks vorbelege, ohne jede Kategorie einzeln zu tippen.
- **Ausgangslage:** Ein neuer Monat beginnt und viele Kategorien sind noch leer.
- **Ablauf:**
  1. Ich öffne „Plan › Monat“ für einen einzelnen Monat; leere Kategorien zeigen blasse Vorschläge.
  2. Ich öffne „Automatisch zuweisen“ (bzw. „Verteilen ▾“) und wähle „Wie letzter Monat“, „Ø 3 Monate“ oder „Ziel“.
  3. Im geführten „Geld verteilen“ wähle ich für Kategorien ohne Ziel „Wie letzter Monat“ (Zuweisungen) oder „Ø 3 Monate“ (Ausgaben). Ich prüfe und bearbeite die Vorschau vor „Vorlage zuweisen“.
  4. Alternativ tippe ich im Plan „Leere füllen“. Die App weist nur leere Kategorien zu, in angezeigter Reihenfolge, solange Geld da ist.
  5. Ich kann alles mit „Rückgängig“ in einem Schritt zurücknehmen.
- **Ergebnis:** Die Zuweisungen sind gespeichert; es gibt eine Rückgängig-Gruppe.
- **Abnahmekriterien:**
  1. Ohne Bestätigung („Leere füllen“ bzw. „Vorlage zuweisen“) wird nichts gespeichert. Vorlagen ohne historische Werte sind mit Begründung gesperrt; manuelle Überschreitungen zeigen den bestehenden Dispo-Hinweis.
  2. Ist nicht genug Geld da, wird in Reihenfolge teilweise gefüllt; die Lücke bleibt sichtbar.
  3. Bei mehreren Monaten ist die Funktion mit „Nur bei einem Monat“ gesperrt.
  4. Gibt es nichts zu füllen, steht „Keine leere Kategorie mit Vorschlag“.
  5. „Rückgängig“ und „Wiederholen“ stellen den Stand her.
- **Status:** live; Assistenten-Vorlagen implementiert, Abnahme offen — **Verweis:** Y09a, #1097

### P-05 – Geld verteilen, geführt
- **Story:** Als Nutzer möchte ich am Gehaltstag Schritt für Schritt Geld verteilen, damit ich keine Kategorie vergesse und am Ende weiß, dass jeder Euro eine Aufgabe hat.
- **Ausgangslage:** Das Gehalt ist da, „Zu verteilen“ ist positiv (oder es ist zu viel zugewiesen).
- **Ablauf:**
  1. Ich tippe in Heute auf den Wert „Zu verteilen“ (sobald er nicht null ist) oder bei „Als Nächstes“ auf „Verteilen“ oder in Plan › Monat auf „Geld verteilen“ (Menü „Verteilen“ › „Schritt für Schritt verteilen“).
  2. Schritt „Eingang prüfen“: gebuchte Einnahmen im Budgetmonat und erwartete Zahlungen werden gezeigt; nur Gebuchtes ist verteilbar.
  3. Schritt „Lücken“: unterfinanzierte und überzogene Kategorien werden aufgelistet.
  4. Schritt „Zuweisen“: Ich wähle eine historische Vorlage für Kategorien ohne Ziel, passe die Vorschau an und bestätige „Vorlage zuweisen“. Alternativ weise ich je Zielkategorie zu; „Zu verteilen jetzt“ sinkt mit.
  5. Schritt „Rest und Zusammenfassung“: ich sehe „Änderungen in diesem Durchgang“ und kann mit „Rückgängig“ zurücknehmen oder „Zurück zum Plan“ gehen.
- **Ergebnis:** Zuweisungen sind gespeichert; bei null steht „Jeder Euro hat einen Job.“
- **Abnahmekriterien:**
  1. Ein Fortschritt ist sichtbar; ein abgebrochener Durchgang lässt sich fortsetzen.
  2. Am Ende ist „Zu verteilen“ null oder der Rest wird genannt.
  3. Ist nichts zu verteilen, steht „Nichts zu verteilen.“
  4. Schlägt ein Schreibvorgang fehl, steht „Das hat nicht geklappt. Versuch es noch einmal.“ und es wird nichts doppelt gebucht.
  5. Auf dem Handy (390 px) ist jeder Schritt bedienbar.
  6. Beide Vorlagen schreiben erst nach Bestätigung in einer rückgängig machbaren Gruppe. Ohne historische Werte sind sie mit Begründung gesperrt. Die Vorschau bleibt auf „Zu verteilen“ begrenzt; manuelle Überschreitungen zeigen den bestehenden Dispo-Hinweis. Alle Beträge bleiben centgenau.
- **Status:** live; Vorlagen-Erweiterung implementiert, Abnahme offen — **Verweis:** #1055, #1071, #1097
- Hinweis: #1055 ist im GitHub-Stand noch offen; #1071 (drei Kleinpunkte) ist geschlossen. Status vor Abnahme prüfen.

### P-06 – Überziehungen decken
- **Story:** Als Nutzer möchte ich überzogene Kategorien mit dem größten ausreichenden Vorschlag decken und mehrere per Sammelaktion teilweise decken, damit ich schnell ausgleiche, ohne Geld auf den Konten zu bewegen.
- **Ausgangslage:** Eine Kategorie ist überzogen (rot); Heute zeigt „N Kategorien überzogen“ mit „Decken“.
- **Ablauf:**
  1. Ich tippe in Heute auf „Decken“ oder öffne Plan › Monat mit dem Filter „Überzogen“ (Triage).
  2. Ich tippe bei einer Zeile „Decken“. Der Vorschlag nennt die Quelle („Mit … decken“, „Zu verteilen“ oder die Kategorie mit dem größten ausreichenden Guthaben).
  3. Alternativ wähle ich im Panel „Decken oder verschieben“ und gebe Betrag, Richtung „Hierher“ oder „Von hier weg“ an.
  4. Für mehrere: „Überzogene decken“ (Menü „Verteilen ▾“) öffnet dieselbe Vorschau wie Monatsabschluss Schritt 3: Quelle wählen, Quellen/Ziele/Beträge und Rest prüfen, „Deckung anwenden“. Die bisherigen direkten Quellaktionen „Alle aus <Quelle> decken“ bleiben verfügbar.
  5. Die App meldet „… von <Quelle> zu <Kategorie> verschoben“, bei Rest „… bleiben offen“.
- **Ergebnis:** Geld ist zwischen Kategorien verschoben; die Kontosumme bleibt gleich. Als eine Gruppe rückgängig machbar.
- **Abnahmekriterien:**
  1. Die Quelle wird benannt.
  2. Die Sammeldeckung ist mit „Rückgängig“ vollständig zurücknehmbar.
  3. Ist kein freies Geld da, ist die Aktion mit „Kein freies Geld zum Decken“ gesperrt.
  4. Eine Teildeckung nennt den Rest, der offen bleibt.
  5. Verweigert der Server (Regelverstoß), erscheint die deutsche Meldung als Hinweis.
  6. Die gemeinsame Vorschau schreibt nichts dauerhaft. Abbrechen verändert nichts; bei zwischenzeitlicher Änderung verweigert der Server das Anwenden bis zur erneuten Vorschau.
- **Status:** live; Vorschau-Erweiterung implementiert, unabhängig geprüft; Live-Abnahme offen — **Verweis:** Y10, #1096

### P-07 – Zahlungskategorien für Kreditkarten
- **Story:** Als Nutzer möchte ich Kreditkarten und Barvorschüssen eine Zahlungskategorie zuordnen, damit Kartenkäufe Geld in die Zahlungskategorie schieben und die Kartenschuld gedeckt ist.
- **Ausgangslage:** Ich lege eine Kreditkarte an oder sehe eine Kartenschuld im Plan.
- **Ablauf:**
  1. Ich öffne „Einstellungen › Kategorien“ und lege eine Kategorie mit dem Feld „Kreditkarte“ an (Karte wählen).
  2. Ohne Kartenkonto steht der Hinweis „Lege zuerst ein Kreditkartenkonto an.“
  3. Ich buche einen Kauf mit der Karte in einer Ausgabenkategorie.
  4. In „Plan › Monat“ wandert der Betrag in die Zahlungskategorie der Karte.
  5. Ist die Ausgabenkategorie leer, zeigt der Plan „neue Kartenschuld“ statt einer Überziehung.
- **Ergebnis:** Die Zahlungskategorie führt das Geld für die Kartenrechnung; ungedeckte Käufe bleiben als Kartenschuld stehen.
- **Abnahmekriterien:**
  1. Jede Karte hat eine Zahlungskategorie.
  2. Ein gedeckter Kauf bewegt Geld dorthin; Verfügbar der Ausgabenkategorie sinkt.
  3. Ein ungedeckter Kauf erscheint als „davon neue Kartenschuld“ im Panel.
  4. Ohne Karte lässt sich keine Zahlungskategorie anlegen.
- **Status:** teilweise — **Verweis:** Y08
- Fehlt noch: Abgleich mit echten Karten und Zahlungssalden (Gate 2). Barvorschuss siehe P-07b.

### P-07b – Barvorschuss mit Gebühr
- **Story:** Als Nutzer möchte ich einen Barvorschuss mit der Kreditkarte als Umbuchung auf die Geldbörse erfassen, damit die Gebühr als Bankkosten getrennt steht.
- **Ausgangslage:** Ich habe mit der Kreditkarte Bargeld abgehoben. Die Bank hat eine Gebühr berechnet.
- **Ablauf:**
  1. Ich lege auf der Kreditkarte eine Buchung an und teile sie auf.
  2. Teil 1: Umbuchung auf die Geldbörse (Zielkonto wählen).
  3. Teil 2: die Gebühr, Kategorie aus der Gruppe „Bank und Gebühren“.
  4. Ich speichere.
- **Beispiel:** 200 € abgehoben, 4 € Gebühr. Die Karte bucht 204 €. 200 € gehen als Umbuchung auf die Geldbörse, 4 € stehen unter „Bank und Gebühren“.
- **Ergebnis:** Die Kartenschuld steigt um 204 €, die Geldbörse um 200 €, die Gebühr zählt als Ausgabe.
- **Abnahmekriterien:**
  1. Die Kartenschuld steigt um die Summe (204 €).
  2. Die Geldbörse steigt um den Barbetrag (200 €).
  3. Die Gebühr (4 €) erscheint unter „Bank und Gebühren“.
  4. Ein „Rückgängig“ nimmt beide Teile zurück.
- **Status:** live
- Code: Aufteilungszeilen können ein Zielkonto tragen (Umbuchungsteil, `transferAccountId` in `apps/web/src/ledger/api.ts`) und neben Kategorie-Teilen stehen. Keine neue Funktion nötig.

### P-08 – Monat als Wasserfall mit Triage
- **Story:** Als Nutzer möchte ich den Monat als Wasserfall (neun Stufen) mit Triage sehen, damit ich erkenne, welche Stufe als Nächstes Geld braucht und was dringend ist.
- **Ausgangslage:** Ich will wissen, wohin das Geld des Monats fließt und wo es fehlt.
- **Ablauf:**
  1. Ich öffne „Plan › Monat“ und wähle im Segment „Ansicht“ den Wasserfall (bzw. „Wasserfall-Stufen“ im Monatsüberblick).
  2. Ich lese je Stufe Ziel und Deckung.
  3. Ich tippe „Stufe füllen“; die App weist die Stufe aus „Zu verteilen“ zu.
  4. Ich wähle den Filter „Braucht Aufmerksamkeit“ bzw. „Überzogen“ (Triage). Dringendes steht zuerst.
- **Ergebnis:** Eine gefüllte Stufe ist als Zuweisung gespeichert; „Rückgängig“ möglich.
- **Abnahmekriterien:**
  1. Die neun Stufen stehen in der vereinbarten Reihenfolge.
  2. Die Triage zeigt überzogene Kategorien vor unterfinanzierten.
  3. Ohne Einnahmen im Monat steht „Ohne Einnahmen im Monat gibt es keine Anteile.“
  4. „Stufe füllen“ ist bei „Nichts zu verteilen“ gesperrt.
- **Status:** live — **Verweis:** Y09

### P-09 – Wiederkehrende Zahlungen
- **Story:** Als Nutzer möchte ich wiederkehrende Zahlungen (wöchentlich bis jährlich) mit Versionen und Fälligkeiten pflegen, damit Abbuchungen und Eingänge erwartet werden und verpasste Zahlungen auffallen.
- **Ausgangslage:** Ein Abo, eine Miete oder ein Gehalt kommt regelmäßig.
- **Ablauf:**
  1. Ich öffne „Plan › Wiederkehrende Zahlungen“ (`/plan/erwartet`; Ansichten „Anstehend“, „Kalender“, „Verträge und Abos“).
  2. Ich wähle „Wiederkehrende Zahlung anlegen“, fülle „Art der Zahlung“ (Ausgabe/Einnahme), Betrag, Konto, Kategorie, „Rhythmus“ und „Start“ und speichere.
  3. Ich öffne eine Zahlung: „Nächste Termine“ und „Letzte Fälligkeiten“ erscheinen.
  4. Ich wähle „Neue Version“ (Betrag „Gilt ab“), „Zahlung pausieren“ oder „Zahlung beenden“.
  5. Eine eindeutige Abbuchung wird automatisch verknüpft (Konto, Gegenpart bzw. Bankname, Betrag innerhalb der Toleranz, Fälligkeit innerhalb des Datumsfensters); die Fälligkeit gilt als bezahlt. Ist die Zuordnung nicht eindeutig, steht unter „Konten › Prüfen“ der Vorschlag „Abbuchung zuordnen“ mit „Zuordnen“ und „Nicht zuordnen“. Von Hand geht es weiter mit „Buchung verknüpfen“. Bei Umbuchungen mit festem Betrag schlägt die App nur Abbuchungen vor, die höchstens ein Viertel vom erwarteten Betrag abweichen.
- **Ergebnis:** Die Zahlung steht im Plan und in der Prognose; die Aktion ist als Ganzes „Rückgängig“ machbar. Jede automatische Verknüpfung ist ein eigener Schritt im Verlauf und mit einem „Rückgängig“ zurückzunehmen.
- **Abnahmekriterien:**
  1. Anlegen, ändern, beenden funktionieren; „Zahlung löschen“ fragt nach.
  2. Eine zugeordnete Buchung und eine verpasste Zahlung sind sichtbar (Soll/Ist/Abweichung).
  3. Ein Betrag ≤ 0 wird mit „Bitte einen Betrag über 0 eintragen.“ abgelehnt.
  4. Fälligkeitstag 31 gilt als letzter Tag des Monats.
  5. Eine Version „Gilt ab“ ändert nur künftige Termine.
  6. Automatisch verknüpft wird nur bei Ausgaben und nur eindeutig: genau eine passende Buchung, kein anderer Termin könnte sie beanspruchen, Betrag innerhalb der Toleranz und passender Empfänger, Kontakt oder gelernter Bankname. Ohne Gegenpart-Treffer, bei abweichendem Betrag oder mehreren passenden Buchungen bzw. Terminen bleibt es ein Vorschlag in „Prüfen“ (kein Betrag ändert sich still). Der automatische Banklauf lässt Einnahmen und bestehende Verknüpfungen unverändert und setzt überfällige offene Termine nicht auf „ausgefallen“.
  7. Eine verknüpfte Fälligkeit zählt weder in „Frei bis Gehalt“ (Heute) noch in der Liquiditätsprognose als offen. Macht der Nutzer eine Verknüpfung rückgängig oder lehnt einen Vorschlag ab, verknüpft die App dieselbe Buchung nicht noch einmal von selbst.
  8. Jede Zahlung zählt einmal (#1456): Ist der Betrag auf dem Konto schon gebucht, aber noch nicht zugeordnet (genau eine Buchung mit exaktem Betrag im Datumsfenster, ohne Angaben oder als Vorschlag in „Prüfen“), zieht die Prognose ihn nicht noch einmal ab. Wartet ein Vorschlag, heißt der Termin „Zuordnung prüfen“ statt „erwartet“ oder „ausgefallen“. „Überfällig“ summiert nur Termine ohne Buchung; abweichende, ausgefallene und zuzuordnende stehen in „Zu prüfen“.
  9. Geplante Umbuchung (#1456): Bei einer Ausgabe wähle ich unter „Zielkonto (nur bei Umbuchung)“ ein eigenes Konto. Zwischen zwei Budget-Konten bleibt die Haushaltsprognose gleich, je Konto erscheinen Abgang und Zugang. Auf ein Konto außerhalb des Budgets bleibt sie ein Abfluss. Konto und Zielkonto müssen verschieden sein und dieselbe Währung haben.
  10. Abgleich (#1499): Nach jeder Buchung, Umbuchung und jedem Import wird das betroffene Konto sofort abgeglichen; auch ein ausgefallener Termin wird noch verknüpft. Eine Zahlung mit Empfänger nimmt nie eine Umbuchung, eine geplante Umbuchung nur eine auf ihr Zielkonto. Bei mehreren passenden Buchungen wird nie automatisch verknüpft; vorgeschlagen wird die zuletzt bestätigte. Eine bestätigte Zuordnung merkt sich den Händler ohne Betrag, Datum, Kartennummer und Ort.
  11. Kartenabrechnung (#1499): Ist das Zielkonto eine Kreditkarte, wähle ich unter „Betrag“ fix, Kartensaldo oder letzte Abrechnung. Kartensaldo: der nächste Termin nimmt, was die Karte an diesem Tag laut Buchungen schuldet (nie negativ; geplante Kartenausgaben zählen nicht), spätere Termine behalten den fixen Betrag. Letzte Abrechnung: Betrag und Tag der bestätigten Abrechnung; ohne Abrechnung gilt der fixe Betrag und das Formular sagt es.
- **Status:** live; automatische Verknüpfung von Abbuchungen (#1102) im Review, nicht abgenommen. Einnahmen werden weiterhin nur auf Nutzeranfrage verknüpft (siehe P-09a). — **Verweis:** Y11

### P-09a – Acknowledge an income occurrence already received (#1109)

- **Story:** As a user, I want to mark an expected income occurrence as “Bereits erhalten” when its money has already arrived, so that the app does not expect it again.
- **Flow:** Open Plan › Monat › Einnahmen (also reachable from Plan › Zahlungen), choose “Bereits erhalten” on an unlinked occurrence, and inspect it under “Bereits erhalten”. Its original amount is labelled “Planwert”, not a shortfall or an additional receipt. “Rückgängig” restores the expectation through the existing audited action.
- **Acceptance:** The acknowledged occurrence is excluded from open expectations, Heute's free-until-payday inflows and the liquidity forecast. It is never presented as “Fehlbetrag” or “Minderbetrag”. Its original plan amount remains visible in its original currency with amount privacy. Acknowledgment creates no booking, income or expense and does not reduce the month's booked result. Other occurrences, balances, net worth and “Zu verteilen” remain unchanged. Linked occurrences retain the existing guard.
- **Summary continuation (#1116):** The monthly expected total and income-type totals show received household income plus unresolved occurrence remainders. Acknowledging an unlinked occurrence removes only its open amount; received income remains counted, and Undo restores the open amount. Overpayments cannot produce a negative remainder. Unresolved partial payments and deviation labels retain their current behavior. Bookings outside the month/as-of scope retain the existing comparison behavior.
- **Verification flow:** Check the action and Undo both without a separate receipt and with an existing unlinked receipt. For the synthetic case with 7,501 received cents and a 10,001-cent open occurrence, acknowledgment changes expected from 17,502 to 7,501 cents and leaves received at 7,501 cents. The retained 10,001 cents are a plan value, never a missing payment or invented receipt. Check native currency, privacy, both themes and desktop/phone layouts.
- **Status:** Earlier slices merged in #1113 and #1116. The next slice implements the owner's 2026-11-15 acknowledgment wording and no-shortfall presentation using the existing audited single-occurrence action (previous month through twelve months ahead); ready for review after local verification, not live-accepted. No migration.
- **Receipt-link continuation:** For an open unlinked EUR occurrence, offer unclaimed receipts of the same payer, account, income type and month, within its date window and received by today. Only pure income bookings whose amount settles the occurrence under its existing range/tolerance are offered. A single click on the dated, amount-labelled proposal confirms the link; the server revalidates it atomically. The original acknowledgment without a link remains available. Undo restores the open expectation, while the existing booking and received total stay unchanged. Amount privacy also masks proposals. Received early income is excluded from the shared cash forecast (Heute and liquidity) once its live booking is dated on or before the forecast date; Undo restores the expectation. Contract schedules and other financial figures stay unchanged.
- **Receipt-link verification/status:** Repository and API regressions cover explicit linking, stale proposals and grouped Undo; UI/e2e cover the proposal, monthly totals, privacy, themes and phone layout. This continuation is ready for review after local checks, not live-accepted. No migration.
- **Remaining #1109:** Same-payer receipt linking for mismatched amounts, foreign currency, different-month receipts and already-linked combined payments, combined-payment proposal and confirmation, automatic regular/special payslip settlement, settling a linked partial payment, explained-deviation settlement/labels, and outstanding monthly contact compensation claims. These are not delivered by this slice. Combined-payment linking requires extending the current one-booking/one-occurrence model; acknowledgment without a link already works.

### P-09b – Wiederkehrende Zahlungen automatisch erkennen
- **Story:** Als Nutzer möchte ich, dass die App regelmäßige Buchungen ohne erwartete Zahlung selbst erkennt und zur Übernahme anbietet, damit Fixkosten, Abos und Dauereingänge in Plan und Prognose stehen, ohne dass ich sie einzeln anlege.
- **Ausgangslage:** Mehrere gleichartige Buchungen liegen vor (gleicher Empfänger oder gleiche Gegenpartei im Bankumsatz, gleiche Richtung und Konto), aber unter „Plan › Zahlungen“ gibt es noch keine wiederkehrende Zahlung dazu.
- **Ablauf:**
  1. Ich öffne „Plan › Zahlungen“; über der Liste steht „Erkannte wiederkehrende Zahlungen“, je Zeile Name, Rhythmus, Kategorie, Anzahl der Buchungen, letztes Datum und Betrag.
  2. Ich wähle „Übernehmen“: die App legt die wiederkehrende Zahlung mit erkanntem Rhythmus, Betrag, Kategorie und Konto an.
  3. Oder ich wähle „Verwerfen“; der Vorschlag kommt nicht wieder.
- **Ergebnis:** Erst „Übernehmen“ schreibt eine wiederkehrende Zahlung, „Verwerfen“ merkt sich nur die Entscheidung; beides lässt sich mit „Rückgängig“ zurücknehmen.
- **Abnahmekriterien:**
  1. Erkannt wird ab drei Buchungen in regelmäßigem Abstand (wöchentlich, 14-tägig, monatlich, vierteljährlich, halbjährlich, jährlich), Betrag innerhalb ±10 % (bei festen Beträgen exakt), letzte Buchung nicht älter als 1,5 Zyklen.
  2. Prozessor-Vorsätze („PayPal *“) und wechselnde Ziffern im Bankumsatz trennen eine Gegenpartei nicht in mehrere Gruppen.
  3. Gruppen mit bestehender wiederkehrender Zahlung (gleicher Empfänger oder Name) oder mit verknüpften Terminen erscheinen nicht.
  4. Das reine Erkennen schreibt nichts.
- **Status:** live (Train 21, #1338; Stand 26.11.2026, Nutzerabnahme offen) — **Verweis:** #1338

### P-10 – Sparziele und Rücklagen
- **Story:** Als Nutzer möchte ich Sparziele und Rücklagen führen und Kategorieziele übernehmen, damit ich sehe, wie weit ich bin und wie viel ich monatlich zurücklegen muss.
- **Ausgangslage:** Ich spare auf etwas mit Betrag und Datum.
- **Ablauf:**
  1. Ich öffne „Plan › Sparziele“ (`/plan/sparziele`) und tippe „Neues Sparziel“.
  2. Ich fülle „Name“, „Ziel“ (Betrag), „Zieldatum“, „Kategorie“ und „Verknüpft mit“ (Konto) und tippe „Anlegen“.
  3. Die Liste zeigt „Gespart“, „Fehlt“, „Nötige künftige Rate“ und Fortschritt.
  4. Mit „Ziel abstimmen“ gleiche ich einen Stand mit der Kategorie ab.
  5. In Plan › Monat sehe ich die Rate im Monat; „Ziele finanzieren“ in Heute führt hierher.
- **Ergebnis:** Das Ziel ist gespeichert und erscheint in Heute, Plan und Reports.
- **Abnahmekriterien:**
  1. Ziel mit Betrag und Datum anlegen; der Fortschritt wird angezeigt.
  2. Ohne Name, Ziel über 0 oder Kategorie meldet das Formular „Bitte … eintragen/wählen.“
  3. Ohne Sparziele steht „Noch keine Sparziele“.
  4. Ein Ziel ohne Datum zeigt „ohne Datum“ und keine Rate.
  5. Ein erreichtes Ziel steht als „Erreicht“.
- **Status:** live — **Verweis:** Y12

### P-11 – Jahresplanung mit Ereignissen
- **Story:** Als Nutzer möchte ich in Plan › Jahr geplante Ereignisse pflegen und im Szenario durchrechnen, damit ich große Ausgaben (Urlaub, Reparatur) vorausplane und sehe, ob das Geld bis Jahresende reicht.
- **Ausgangslage:** Eine große Ausgabe oder Einnahme steht im Jahr an.
- **Ablauf:**
  1. Ich öffne „Plan › Jahr“ (`/plan/jahr`); zwölf Monate und Kennzahlen stehen in der Tabelle.
  2. Ich wähle „Ereignis planen“ und fülle „Art“ (Ausgabe/Einnahme), „Betrag je Termin“, „Datum / Beginn“, „Budget-Konto“, Kategorie und Wiederholung (Einmalig, Monatlich, Quartalsweise, Jährlich, Bestimmte Monate).
  3. Ich tippe „Ereignis speichern“; „Ereignis gespeichert.“ erscheint.
  4. Im Szenario („Plan“ / „Plan ohne Auswahl“) wähle ich Ereignisse ab; die Zeile „Geld bis Jahresende“ zeigt die Wirkung.
  5. Ich kann ein Ereignis „Ereignis bearbeiten“ oder entfernen („Ereignis samt Wiederholungen entfernen?“) und mit „Rückgängig“ zurückholen.
- **Ergebnis:** Das Ereignis ist gespeichert; das Szenario ändert nichts am Plan und bucht kein Geld.
- **Abnahmekriterien:**
  1. Anlegen, bearbeiten, entfernen und rückgängig machen funktionieren.
  2. Zwölf Monate sind sichtbar; ein Jahreswechsel ist über „Vorjahr“/„Nächstes Jahr“ möglich.
  3. Ein ungültiger Betrag meldet „Ungültiger Betrag“.
  4. Das Szenario überschreibt gespeicherte Werte nicht; ohne Auswahl gilt der gespeicherte Plan.
  5. Ungespeicherte Angaben werden mit Rückfrage geschützt.
- **Status:** teilweise — **Verweis:** Y14
- Fehlt noch: Abnahme durch den Nutzer (Gerät und Optik); keine Hochrechnung zusätzlicher Einnahmen.

### P-12 – Ruhigerer Plan und Buchungsliste
- **Story:** Als Nutzer möchte ich Plan und Buchungen ruhiger und fokussierter, damit mich Farben und Details nicht ablenken und ich Probleme schneller sehe.
- **Ausgangslage:** Ich arbeite länger im Plan oder in der Buchungsliste und werde von vollen Kategorien und unruhigen Zeilen abgelenkt.
- **Ablauf:** (geplant, fünf kleine Verbesserungen laut Issue)
  1. In „Plan › Monat“ zeigen voll gedeckte Kategorien nur eine leere, farblose Spur; Farbe nur bei fehlendem oder überzogenem Geld.
  2. Am Desktop färbt sich die Zeile beim Darüberfahren dezent ein.
  3. Der Filter „Braucht Aufmerksamkeit“ zeigt nur überzogene und unter Ziel liegende Kategorien; Gruppen mit Treffern bleiben sichtbar.
  4. Beim Abwärtsscrollen klappt die Monatsleiste ein, beim Hochscrollen kommt sie wieder.
  5. In „Alle Buchungen“ sind geprüfte Buchungen leicht gedimmt, unkategorisierte deutlich markiert.
- **Ergebnis:** Nur Darstellung; keine Logikänderung.
- **Abnahmekriterien:**
  1. Voll gedeckte Kategorien tragen keine Farbe, überzogene bleiben rot.
  2. Der Filter „Braucht Aufmerksamkeit“ lässt sich mit „Filter entfernen“ wieder aufheben.
  3. Die Monatsleiste ist nach Hochscrollen wieder sichtbar.
  4. Hell/dunkel, Desktop und iPhone gleich lesbar.
- **Status:** live (Stand 26.11.2026: alle verknüpften Issues erledigt; Nutzerabnahme offen) — **Verweis:** #992
- Fehlt noch: Punkt 3 (Filter „Braucht Aufmerksamkeit“) existiert im Plan bereits; Punkte 1, 2, 4, 5 sind laut Issue offen und im Code zu prüfen.

### P-13 – Forecast backtest (#1292)

- **Story** As a budget user, I can open “Prognose im Rückblick” in Plan › Prognose to see how closely the month-start account forecast matched the ledger.
- **Acceptance** The disclosure covers the six most recent completed months. It shows separate mean absolute errors for month-end and each month's lowest daily closing balance, with the largest differences and their possible causes. Months without comparable account data do not appear as zero errors.
- **Operator** Run `npx tsx scripts/forecast-backtest.ts --database <ledger.sqlite> [1-24]` on an authorized local copy. The report uses only bookings dated and known by the first day's close in Vienna as opening inputs, reconstructs retained plan and schedule history, and compares against the current dated ledger. Unassigned household estimates do not enter individual account paths. Output amounts are integer cents, and causes without sufficient evidence remain unclassified.
- **Data limits** Revisions depend on retained audit history. Months that ended before the data takeover into the app (all rows were created then, so history cannot be rewound) are replayed with the plan as it stood at the end of the onboarding week instead of being dropped; before this fix the disclosure showed “keine vergleichbaren Kontostände” on such ledgers. The report omits account-months that require a historical FX rate because the rate table does not retain publication history.
- **Status** In review. The disclosure and CLI read the ledger without creating bookings, adjustments or Undo entries.

### P-14 – Prognose-Seite knapp gehalten (#1343)

- **Story:** Als Nutzer möchte ich auf Plan › Prognose nur die nötigen Erklärtexte lesen und „Tilgen oder investieren“ auf breiten Fenstern übersichtlich nebeneinander sehen.
- **Ablauf:**
  1. Ich öffne Plan › Prognose (von Heute über „Details“ an der Kontoprognose; „Zurück“ links führt wieder zu Heute).
  2. Ich lese Tiefpunkt, Diagramm und Zahlungstabelle; die Erklärtexte sind auf je einen kurzen Satz reduziert.
  3. Ich klappe „Tilgen oder investieren“ auf: ab 1024 px Breite stehen links die Eingaben, rechts das Ergebnis; schmaler untereinander.
- **Ergebnis:** Nur Anzeige. Es wird nichts gebucht.
- **Status:** live (Stand 26.11.2026: alle verknüpften Issues erledigt; Nutzerabnahme offen) — **Verweis:** #1343

- **Prognose am Telefon (#1357):** „Liquidität je Konto“ zeigt je Konto einen kompakten Block ohne innere Scrollbox; für Kreditkarten (kein Zahlungskonto) wird kein „Engpass ab“ gemeldet. Die Zahlungstabelle ist am Telefon eine zweizeilige Liste (Name + Betrag, darunter Datum und Kontostand) ohne seitliches Wischen und ohne Zeile „Heute“; am Desktop bleibt die Tabelle. Status: live mit Train 23 (Nutzerabnahme offen).
- **Kennzahlen widerspruchsfrei (#1352):** Im Plan heißt die Kopfzeilen-Zahl „Einnahmen im Budget“ (alles, was auf Zu verteilen eingeht), die Karte „Geplante Einnahmen: erhalten … von erwartet …“ (nur erwartete Zahlungen). Auf Prognose steht der Tiefpunkt der Grafik für alle Budget-Konten mit erwarteten Eingängen, „Tiefster Stand ohne erwartete Eingänge“ in „Liquidität je Konto“ gilt bis Gehalt + 30 Tage; der Untertitel ist auf „Grundplan · 10 % Puffer“ gekürzt. — **Status:** live mit Train 23 (Nutzerabnahme offen) — **Verweis:** #1352
### P-xx – Plan: Namen und Hilfstext bei 1280/1440 px, Plan am Telefon (#1355, #1358)
- **Story:** Als Nutzer möchte ich im Plan Kategorienamen vollständig lesen und am Telefon schnell zu überzogenen Kategorien kommen, damit ich nicht durch lange Seiten scrollen muss.
- **Abnahmekriterien:** Desktop (bis 1500 px) zeigt den Hilfstext („Überzogen …“, „Nichts ausgegeben“) unter dem Namen statt in einer eigenen Spalte; Suchfeld-Platzhalter „Kategorie suchen“ ist nie abgeschnitten; Telefon: auf-/zugeklappter Zustand je Kategoriegruppe wird im Browser gemerkt (bei gesperrtem Speicher bleibt alles offen); bei überzogenen Kategorien erscheint über der Liste die Zeile „n Kategorien überzogen · Anzeigen →“, die den Filter „Überzogen“ setzt; lange Gruppennamen umbrechen auf höchstens zwei Zeilen, Griff, Pfeil und „+“ behalten eigenen Platz; der Satz „Enthält … ohne Kategorie · Prüfen“ steht als eine fließende Zeile.
- **Status:** live mit Train 23 (Nutzerabnahme offen) — **Verweis:** #1355, #1358

- **Als Nutzer** will ich, dass erwartete Zahlungen automatisch mit Buchungen abgeglichen werden (2 Minuten nach dem Serverstart, danach alle 6 Stunden; abschaltbar mit `BUDGET_EXPECTED_MATCH=0`), damit bezahlte Termine nicht „überfällig“ bleiben und „Frei bis Gehalt“ stimmt. Ein Termin mit offenem Zuordnungsvorschlag wird nie als ausgefallen markiert; wiederkehrende Umbuchungen werden als Vorschlag gegen die Umbuchungs-Buchung des Kontos gestellt; ein Termin in der Zukunft wird nie ausgefallen (auch nicht durch „Verknüpfung lösen“).
- **Status:** live mit Train 25 (Nutzerabnahme offen) — **Verweis:** #1376
### P-xx – Plan-Unterseiten und Plan bei 1280 px (#1381, #1371)
- **Story:** Als Nutzer möchte ich auf Plan keine leere „Einnahmen –“-Kachel sehen, bei 1280 px mit Inspektor Filter und „Monate“ ohne Überlappung bedienen und in „Erwartet“ lange Zahlungsnamen (max. 2 Zeilen) lesen.
- **Abnahmekriterien:** Kachel „Einnahmen im Budget“ nur mit Wert; unter 1366 px stehen die Filterchips in eigener Zeile, Hilfstexte dürfen unter den Namen umbrechen; „Zahlung“ in Plan › Erwartet hat Vorrangbreite.
- **Status:** live mit Train 25 (Nutzerabnahme offen) — **Verweis:** #1381, #1371
### P-xx – Prognose mit Blueprint-Kartenkopf und ruhigem Rot (#1430)
- **Story:** Als Nutzer möchte ich die Abschnitte der Prognose nummeriert sehen und Rot nur dort, wo der Kontostand erstmals unter null fällt, damit ich den Handlungsbedarf sofort finde und spätere Monate ruhig lesen kann.
- **Abnahmekriterien:** „Kontostand Budget-Konten“, „Liquidität je Konto“ und „Vorausschau je Monat“ tragen die Positionsnummern 1–3; in der Vorausschau ist je Spalte („Tiefpunkt“, „mit Puffer“) nur der erste Monat unter null rot, spätere stehen mit Minus in Tinte; die Spaltenköpfe von „Liquidität je Konto“ sind technische Etiketten wie in den anderen Tabellen; Zahlen unverändert.
- **Status:** live (Nutzerabnahme offen) — **Verweis:** #1430

- **Ergänzung Blueprint-Kennzahl (#1440):** live (Nutzerabnahme offen). In Plan › Monat steht „Zu verteilen“ auf weißer Karte mit Titel über der Zahl und am Telefon in derselben Größe wie die Hauptkennzahl anderer Seiten; in Plan › Jahr tragen „Frei, kumuliert“ und „Ereignisse“ die Positionsnummern 1 und 2. Zahlen und Bedienung unverändert.

### Planned payments every n months (#1477)

As a planner, I want to enter a debit every two to eleven months once, so that the calendar shows the actual due dates and the plan shows its rounded monthly share. I can change the interval without moving linked payments or rewriting past occurrences.

When I change a monthly payment to every few months, I choose a required start date so that past payments do not determine the new cycle. The form suggests the next open due date. Changing to another rhythm clears the month interval.
