# Production planner UX audit

Reviewed December 9, 2026 for the dough team and the bake / freeze / pack team. Staff open `static/production/index.html` on a phone or tablet. The dough link in use is `?role=dough`. Bake / freeze / pack is `?role=bfp`.

Screenshots were taken locally with sample orders (not live production data) at phone width (390px) and tablet width (768px). The live page is behind the staff code, so the pictures use the same screen the code renders.

Open pull requests that also edit this page, and that this change does not try to replace:

- [#257](https://github.com/dangpretz/website/pull/257) partial trays and aged leftover dough
- [#258](https://github.com/dangpretz/website/pull/258) planner notes on cards
- [#259](https://github.com/dangpretz/website/pull/259) overdue order order and tray sizes

Planning math, batch caps, and tray sizes are unchanged. Those three PRs will conflict in `static/production/index.html` when they merge.

## Second pass (Drew's review)

Staff use this on a phone. Everything below was checked at 390×844. Body text is 16px or larger. The main button is full width and at least 56px tall. Nothing sits in a side-by-side pair of buttons. The page does not scroll sideways.

### How progress is recorded

The old card showed the same count four ways (big number, dots, the number again between − and +, a pretzel box, and a bar), plus a scan field and two postpone buttons next to each other. A new person could not tell what one tap meant.

Each card now has one job sentence, one count line, and one red button.

- Dough: "Terminé una tanda (24 pretzels)" / "I finished a batch (24 pretzels)". The count is "3 de 9 tandas listas".
- Bake: "Terminé una charola (2 pretzels)" / "I finished a tray". Then step 2 is a sentence (put the trays in the freezer — not a second counter). Step 3 is "Cerré y etiqueté una caja" / "I closed a box and labeled it", plus a full-width row per box.
- Undo is a separate full-width button under the red one, not beside it.
- Postpone, undo-postpone, and the typed pretzel count are inside "Más opciones".

That is one way to add work and one way to take it back. The typed count is only for fixing a wrong number.

![Mammoth dough card before, 390px](production-planner-ux/before-dough-mammoth-card.png)

![Mammoth dough card after, 390px](production-planner-ux/after-dough-mammoth-card.png)

![Mammoth bake card before, 390px](production-planner-ux/before-bfp-mammoth-phone.png)

![Mammoth bake card after, 390px](production-planner-ux/after-bfp-mammoth-card.png)

Full screens:

![Dough screen, 390px](production-planner-ux/after-dough-full.png)

![Bake screen, 390px](production-planner-ux/after-bfp-full.png)

### What left the staff screens

- Bake / freeze / pack no longer shows any dips.
- Dough no longer shows hot ranch, sweet cream, or house mustard. Cheese dip stays, as "Terminé una tanda de queso", with no on-hand inventory number.
- The on-hand inventory editor, FOH-per-day, and runway figures were on the dip cards. Staff do not need them to make the batch. They stay on the manager and FOH views.
- The dough/frozen counts that used to sit under Detalles are gone from the staff card.
- Ingredient scans are not on each dough card.

### Cleaning list

Every task is "Antes de irte" / "Before you leave". There is no "while you work" group. Daily tasks are under "Hoy (diario)". Weekly tasks that fall today are tappable and tagged with the weekday. "Qué toca esta semana" lists each weekly task with its day and whether it is done, missed, today, or not yet. Mop and fridge cleaning stay weekly (dough mop Tuesday, bake mop Saturday, fridge rollout Thursday for bake). Bathrooms now include restocking paper, soap, and towels, and mopping the bathroom floor. Edit the list in `scripts/boh-tasks.js`.

### Lot tracking (barcodes only)

The DPC lot is the dough day, `YYMMDD`. December 9, 2026 is `261209`. The dough screen says "Lote de hoy: 261209". Every ingredient scanned that day is stored with that lot. This repo does not print box or bag labels. `static/barcode-lookup` and the delivery planner only store barcodes someone already scanned onto a delivery. Receiving scans supplier barcodes. There is no label layout, no barcode image, and no print stylesheet for product labels. Whatever prints the barcode sticker sits outside this website. The bake card therefore says "Pon la etiqueta con código de barras" / "Put the barcode label on the box." The lot is still saved automatically when they press the box button. Staff are not asked to write the lot by hand.

There is no lot photo. If the camera cannot read a code, "No se lee" opens the type-in field. A USB scanner still works in that field. Supplier lot and expiry are saved only when they are already inside a GS1-128 barcode.

iPhone Safari has no `BarcodeDetector`. The button opens the rear camera with `getUserMedia` (HTTPS only). Chrome uses `BarcodeDetector` when the phone has it. Otherwise frames are read with a bundled ZXing decoder (`scripts/vendor/zxing-browser.js`), loaded only after the tap. If permission is denied, the screen says to allow the camera in Settings and to type the code.

![Camera open, mocked preview, 390px](production-planner-ux/after-dough-camera.png)

Manager view only (not on the staff screens): "Buscar un ingrediente". Type a name or barcode. It lists the lot days that code was scanned and the customers whose boxes were checked with that lot.

What is still missing for a full recall: an order is linked only when someone taps the box, because that tap stores the lot and the delivery id together. A delivery that shipped without a pack tap is not in the list. The delivery log itself does not store a dough lot. Old rows from before this change have no lot.

Recipe use when a dough batch is logged is unchanged. Scanning does not deduct ingredients.

## Before

`?role=dough` did not open the dough screen. It opened the manager planner: worker counts, capacity, every SKU, and the dips block.

![Dough link before, phone](production-planner-ux/before-dough-phone.png)

The real dough screen (`?role=shape`) and the bake screen (`?role=bfp`):

![Dough team before, phone](production-planner-ux/before-shape-phone.png)

![Bake team before, phone](production-planner-ux/before-bfp-phone.png)

![Dough link before, tablet](production-planner-ux/before-dough-tablet.png)

![Dough team before, tablet](production-planner-ux/before-shape-tablet.png)

![Bake team before, tablet](production-planner-ux/before-bfp-tablet.png)

Tablet is the same narrow column with more empty margin. The problems below show up on both sizes.

## Findings

### High

1. **`?role=dough` opened the manager page.** The dough crew's link showed capacity, "Trabajadores", and every product, including controls they should not be using. Fix: `dough` is the same screen as `shape`, including the staff-code check.

2. **Nothing said what to do next.** The dough list started with an ingredient-log link, a batch total, then an in-progress card, and the "prep window closed" items sat under that. Fix: a **Siguiente / Next** banner names the first card, and morning or overdue cards sit under **Haz esto primero / Do this first**, above in-progress work.

3. **The + / − buttons could double-count.** Each tap saved "what this phone thinks the total is" minus "what this phone last saved". A phone that had not refreshed, or that still held an old total after someone else logged trays, sent that whole gap again. A typed number had the same problem. Two phones logging the same trays both got added. Fix: a tap sends only that tap. A typed pretzel count is checked against a fresh read of the log and only the difference is saved. A save that already landed is not sent again if the refresh fails. What is still open: if two people tap + for the same tray at the same moment, both taps still count. Stopping that needs the log to reject a stale write. This page cannot do that by itself.

4. **Bake / pack never said to label the box now.** Cases were a row of 22px squares with no instruction. Fix: a yellow note at the top of the bake screen, in Spanish and English: label each box as soon as you close it. The same line sits on the pack list. The squares are 44px.

5. **The + button was below the fold on a dough card.** Each card showed batches, pretzels, pips, a scan field, and then the buttons. Fix: one count, then 64px + / − buttons, then the helper line. The scan field and "defer to tomorrow" stay on the card, under the buttons.

6. **Labels assumed people already knew the jargon.** "Equipo HCE", "SEM", and a bake meter that said "tandas". Fix: the headers say **Masa** and **Horno y empaque** (Dough, Bake & pack). The week button says **Semana**. The bake meter counts bandejas / trays.

7. **A failed save was a tiny "error".** Fix: a red banner. "No se guardó. Revisa la conexión y vuelve a tocar."

8. **Cleaning was a different job from the list in people's heads, and it was not on the screen.** Fix: today's tasks are on the same page. See below.

### Medium

9. **Helper text and details were 11px.** Raised to 14px. Day arrows, refresh, language, week, and defer are at least 44px tall.

10. **An empty make-day said "nothing scheduled" and stopped.** Today's tasks still show, and the "before you leave" group moves up because there is nothing left to make.

11. **"You can close the app" could appear while cleaning was unfinished.** That line now waits until the make-list, the dips, and today's tasks are all done.

12. **The count is still repeated** (big number, stepper center, pretzel field). Left as-is so someone can still type an exact pretzel count.

13. **Defer to tomorrow is still one tap**, easy to hit by accident. Not changed.

14. **The dips block still sits at the bottom** of both team screens ("Cheese dip", "FOH", "Abastecido"). It is not this crew's work. Left as-is so dip batches do not disappear from a clear pretzel day.

### Low

15. The week list still says Shape / BFP / HCE.
16. The page stays a 640px column on a tablet.
17. Pips are decorative once the count is past 12.
18. Suggested tasks (below) are on the list until Drew deletes them. They are not marked on screen, so the crew is not asked to decide.

## How a task gets marked done

One tap on the row. Tap again to undo. The row records the signed-in name and the Denver time. Spanish is the main line on the team screens. English is the line under it. The other way around when the page is in English.

![One tap marks the task with a name and time](production-planner-ux/after-bfp-marked-done.png)

The check is a `boh_task` row on the same production log the + button already uses (`/dangpretz/production`). Inventory math ignores that action. The row stores the task id, the team (`shape` or `bfp`), the date, done or not, the name, and the time. The latest row for that team + date + task wins, so an undo is just another row.

The list resets because tomorrow is a different date. A weekly task only appears on its weekday, and the check is stored on that date.

From 2:00pm Denver, or as soon as there is nothing left to make, **Antes de irte / Before you leave** moves above the pretzel cards. Earlier in the day those tasks stay at the bottom of the task card so the make-list stays first.

![Closing task above the bake list after 2pm](production-planner-ux/after-bfp-before-you-leave.png)

## After

Dough link (`?role=dough`), phone and tablet, 10:00am Denver. Next item is the morning-priority dough. Tasks are on the same scroll.

![Dough after, phone](production-planner-ux/after-dough-phone.png)

![Dough after, tablet](production-planner-ux/after-dough-tablet.png)

Bake screen, phone and tablet. Label note, tray count, 44px case squares, tasks underneath.

![Bake after, phone](production-planner-ux/after-bfp-phone.png)

![Bake after, tablet](production-planner-ux/after-bfp-tablet.png)

## Where to edit the task list

`scripts/boh-tasks.js`. Delete a row, or set `enabled: false`. Weekdays are 0 Sunday through 6 Saturday. A list of numbers applies to every team on that task. An object sets each team:

```js
weekdays: { shape: [2], bfp: [6] }  // Tuesday dough, Saturday bake
```

`when: 'closing'` is the "before you leave" group. Anything else is "while you work". `CLOSING_SURFACE_HOUR` is 14 (2:00pm Denver).

### On the list now

Daily, both teams: clean up the work area; wipe surfaces; sweep; wash the dishes you used and put them in the drying area; put product back in the fridge with the open date.

Mop the kitchen floors, closing: dough Tuesday, bake Saturday.

Weekly deep clean: pull out the tables and sweep underneath, and organize dry goods and the fridge (throw out anything expired). Dough Wednesday, bake Thursday. Bake also rolls out the refrigerators and mops behind them on Thursday.

Bathrooms, one team each: bake Wednesday, dough Thursday.

Line machine and change the line: bake, Monday.

### Suggested, still on the list

Drew can delete these in `scripts/boh-tasks.js`. They are marked `suggested: true` in that file only.

- Daily, both teams: trash and recycling, new liners. Sanitize the handwash and prep sinks, restock soap and towels.
- Weekly: insides of fridges and freezers (same days as the deep clean). Wipe the ovens and clean the proofer and racks (bake, Friday). Wipe the mixer and dough sheeter (dough, Friday). Restock packaging and labels and say if something is low (bake, Tuesday).

Not included, on purpose: logging walk-in and freezer temps, and checking pest traps. There is no process for those yet.

## Left for later

- Stop two phones from both counting the same tray when they tap + together. Needs the log to compare-and-swap.
- Take the dips block off the dough and bake screens, or fold real dip work into the Next banner.
- Make "defer to tomorrow" harder to hit.
- Show one count on the card instead of three.
- Plain words on the week list (it still says Shape / BFP).
- Use the extra tablet width, or leave the column and just keep the type large.
