# Staff screens — plan

Drew approved this plan. The phones are built to match it. Planning math does not change: dough is still scheduled 2–7 days before delivery, bake 1–3 days before.

## 1. Who uses it

Dough: Julia, Miriam, and Gisela are in every dough shift. Marvin is a full dough person on Tuesday and a half day Wednesday and Thursday. Saturday he is on bake. Carlos and Denise are not on this phone.

Bake, freeze, and pack: Marvin on Saturday, plus the other bake people on their days. The schedule does not name those other people. An unset bake day assumes two people.

They are mostly Spanish-first. They use their own phones in a busy kitchen, often with gloves or flour on their hands. Some are new. They already know how to mix, shape, bake, freeze, and pack. The phone says what is on today’s list and gives one button to mark it. It does not teach the job.

## 2. Their day

Dough. They open Masa. The first list is today’s pretzels: how many batches are done, how many to do. They shape. Each finished batch is one press on that row. During the day they open Ingredientes and scan each ingredient they used, with the phone camera. The day’s lot number sits there, small. Before they leave they check today’s cleaning rows.

Bake. They open Horno. The top is how many pretzels of each kind to bake today. Under that, each order they are packing: who it is for, the day to write on the box, and the case count. They bake, freeze, and pack the way they already do. On each box they write the customer and the due date. When an order is packed they press Pedido listo. Before they leave, today’s cleaning.

## 3. What the screen does

Dough phone:

- Today’s batches, one row per pretzel, plus cheese dip on its own row
- Log one finished batch
- Scan today’s ingredients with the phone camera, in its own section
- Today’s cleaning

Bake phone:

- Pretzels to bake today, one line per pretzel
- Today’s orders: customer, due day, cases × pack size
- Mark the order done
- One line for the whole order section: write the customer and the due date on each box
- Today’s cleaning

Left off both staff phones: customer names and due dates on the dough list, trays, Hornear / Congelar / Empacar steps, the weekly “what’s coming” cleaning list, inventory counts, dips on the bake phone, hot ranch, sweet cream, and house mustard, a second language under every line, and any scan box on a pretzel or dip row. Cheese dip stays on the dough phone.

## 4. Screens

Default language is Spanish. The ES · EN switch replaces the words. It does not stack them.

```
MASA                                          ES · EN

Hoy
21oz mammoth                          3 de 9 tandas
[ Terminé una tanda ]
                                              ···
Salsa de queso                        0 de 1 tandas
[ Terminé una tanda ]

Ingredientes de hoy
lote 261209
[ 📷 Escanear ]
escribir código
Harina
Aceite

Limpieza de hoy
☐ Limpiar superficies                          (i)
☐ Barrer                                       (i)
☐ Lavar trastes                                (i)
☐ Guardar producto con fecha                   (i)
☐ Trapear cocina                               (i)
```

The (i) opens the longer instruction. It is not printed on the row.

```
HORNO                                         ES · EN

Hornear hoy
21oz mammoth · 200
7oz plain · 144

Pedidos de hoy
Escribe el cliente y la fecha en cada caja

Delta Center · vie 11
8 × 25 · 21oz mammoth
[ Pedido listo ]
                                              ···

Limpieza de hoy
☐ Barrer                                       (i)
☐ Lavar trastes                                (i)
```

One press does the thing. There is no second “are you sure.”

- Batch: the count goes from 3 de 9 to 4 de 9. ··· holds Deshacer, which takes one batch back.
- Order: the card changes to Listo. ··· holds Deshacer pedido, which puts the order back.
- Cleaning: press the row to check it. The row then shows the name and the time. Press again to clear it.
- Scan: Escanear opens the rear camera and leaves it on. Each new code is added and the phone beeps. The same code within a few seconds is ignored. Listo closes the camera. escribir código is the backup, and a USB scanner can type into that field. Quitar removes a bad scan.

Empty day. Dough says Nada que formar hoy, then ingredients, then cleaning. Bake says Nada que hornear and Sin pedidos hoy, then cleaning.

Finished. A full batch row reads 9 de 9 tandas and the button reads Listo. A finished order reads Listo. Undo stays in ···. No extra banner.

## 5. Design rules

- One language at a time. Staff default is Spanish. ES · EN is the switch already on the page.
- Labels are 2 to 5 words. Drew’s examples: Limpiar superficies, Barrer, Lavar trastes, Guardar producto con fecha, Baños: limpiar, reponer, trapear, Trapear cocina. The long sentence stays behind (i).
- One primary button per row. Undo is in the small menu.
- Phone first. Text at least 16px. Press targets at least 48px, the main button 56px. A normal day fits in about one and a half phone screens.
- No step numbers. No sentences that explain how to bake or pack.

## 6. Behind the scenes

Dough button. Each press adds one batch to the production log (`shape_done`), the same single step a + does today. That adds those pretzels to dough inventory. The lot is the dough date as YYMMDD. December 9, 2026 is 261209. Every ingredient scanned that day is stored with that lot, on the ingredient log, not on the pretzel row.

Order button. The pack log is one row per box: order, product, box number, packed yes or no. The newest row wins. Pedido listo writes packed for every box on that order and puts the dough lot on those rows. Deshacer writes not packed for the same boxes. A recall can go from an ingredient, to the days it was scanned, to the orders whose boxes were marked done.

A bake record (`bfp_done`) takes pretzels out of dough, oldest dough first, and puts them in the freezer. A shipped delivery takes them out of the freezer. Pedido listo writes that bake record for every pretzel on the order, then undo writes the same amount back. Pack rows alone do not move inventory.

Lot on the pack row. Store the oldest dough still in the queue for that pretzel, because that is the dough inventory uses first. If the order draws two dough days, store both lots, oldest first. We do not know which box got which day. The handwritten customer and date are a reminder. The order already has the customer, the date, and the order id.

Manager page keeps the week cleaning list (each task, its day, done or missed) and the ingredient trace lookup. Staff phones show only cleaning due today: the daily tasks, plus a weekly task on its day. Edit the list in `scripts/boh-tasks.js`.

We do not have:

- Which dough day went into which box, when one order uses two dough days.
- A photo or a typed check of the customer and date written on the box.
- A tray count, once the tray buttons are gone.
- Box numbers for items that were never given a case size and a case count. Those can be marked done as one line. The per-box log has nothing to attach to.

## 7. Answers

1. “Today” on the bake phone is the day the planner schedules them to bake and pack. An order that ships Friday can show on Wednesday. It is not limited to orders that leave today.
2. An order is all or nothing. Pedido listo marks every box packed. There is no “3 of 8 boxes.”
3. Pedido listo also writes the bake record for that order’s pretzels, so the freezer count updates. Undo reverses it. One button does not separate a morning bake from an afternoon pack.
4. Both dough-lot days are stored, oldest first. A recall finds the order from either day. Which box got which day is still unknown.
5. Cheese dip stays on the dough phone, as a normal row with a batch count and Terminé una tanda. Hot ranch, sweet cream, and house mustard stay off. No dips on the bake phone. Anyone who already has the bake role opens that phone. Who can open which phone did not change.
