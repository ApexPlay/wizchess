# WizChess - design spec

Standard chess. Captures earn spoils: single-use cards that bend one turn. Chess wins the game; cards never capture, never check and never mate.

## 0. Changes to the agreed rules

Fixes for something broken:
1. **No card turn may leave the opponent without an ordinary (no-card) legal move.** Otherwise Freeze, Shield or Wall could force a stalemate draw.
2. **Shield cannot target a king** (it would switch off check). **Retreat cannot move a king** (teleport out of any mate).
3. **Swap needs two different piece types.** Swapping two rooks would be a free pass.
4. **Mate and stalemate are judged before that turn's cards are drawn.** A random draw can never cancel a mate already on the board.
5. **Full hand:** a common draw is lost, but a rare draw replaces the oldest common card. Otherwise the comeback card would often vanish.

Choices where the wording was open:
- Leap is for bishops, rooks and queens. Retreat and Revive exclude promoted pieces. Twin March cannot promote.
- Royal Stride *is* the turn's move. Sidestep is *extra*, but the sidestepped pawn cannot also make the move.
- "Can't Shield a piece that is giving check" needs no separate code: a card turn can never end in check.

## 1. Turn structure

A turn is one of:
- **Ordinary:** one legal chess move.
- **Quick (Shield, Freeze, Sidestep):** card first, then one ordinary move on the resulting board.
- **Quick (Royal Stride):** the stride is the move.
- **Power / Rare:** the card replaces the move.

At most one card per turn. A card is spent only when the whole turn commits.

End of turn, in this exact order:
1. Remove effects whose `until` equals the current `ply`.
2. **Legality** (if any fails, the turn is illegal and is never offered):
   - a. own king is not attacked;
   - b. card turn only: enemy king is not attacked;
   - c. card turn only: the opponent has at least one legal ordinary move.
3. Update castling rights, en passant, `halfmove`; `ply += 1`; switch `turn`; record the position.
4. Decide mate, stalemate and draws (section 4). If the game is over, stop: no draws from the deck.
5. Draw cards (section 2).

Rule 2b applies even if the check comes from the ordinary move of a quick turn, or from a wall expiring.
Legality is tested only at the end of the turn, except Second Wind's first move (section 3) and the normal castling conditions.

## 2. Earning cards

- Both hands start empty. Hand limit 3. Hands are public; deck order is not. Online is the one exception: each side sees only its own cards. The friend's hand is drawn face down (how many cards, never which), no card name, id or type of it goes into the page, and their draws are announced only as common or rare. This hides the hand from the screen, not from someone reading the game's memory.
- Capture N, B, R or Q: draw 1 common. Every 2nd pawn you capture (running count, including en passant): draw 1 common.
- Lose an R or Q: draw 1 rare. If both players draw, the capturer draws first.
- A captured promoted piece counts as what it is now (queen), for both sides.
- Draws happen at the end of the turn, so a card is always usable on its holder's next turn, including a comeback card.
- **Common deck (27, shared):** 3 each of Shield, Freeze, Sidestep, Royal Stride, Leap, Swap, Retreat, Wall, Twin March. **Rare deck (6, shared):** 3 each of Revive, Second Wind.
- Used and replaced cards go to that deck's discard pile. If a deck is empty when a draw is due, shuffle its discards into it. If both are empty, no card is drawn.
- Full hand (3): common draw is skipped, and the deck is untouched. A rare draw discards the oldest common and takes its place; if all 3 are rare, it is skipped.
- All shuffles use a seeded RNG stored in the state.

## 3. Cards

General rules:
- "Own piece" excludes frozen pieces wherever the card would move it. "Empty" means no piece and no wall.
- `until` is the last ply on which the effect is active; `p` is the ply on which the card is played.
- Cards never capture. Castling rights are lost if a king or rook is moved by any means or a rook is captured, and never return.

| Card | Kind | Exact effect | `targets` |
|---|---|---|---|
| Shield | Quick | Choose an own non-king piece. It cannot be captured (en passant included) while active. The shield follows the piece, which may be the one that moves, or promotes, this turn. `until = p+1`. | `[sq]` |
| Freeze | Quick | Choose an enemy pawn, knight or bishop. It cannot be moved by a move or a card. `until = p+1`. | `[sq]` |
| Sidestep | Quick | An own pawn moves one file left or right to an empty square. Then an ordinary move with a different piece. | `[from, to]` |
| Royal Stride | Quick | King moves exactly 2 squares in one of 8 directions. Both squares empty, neither attacked (test with the king lifted off the board). Allowed while in check. | `[to]` |
| Leap | Power | An own B, R or Q moves along its normal line to an empty square, passing over at least one piece or wall. Any number may be passed. | `[from, to]` |
| Swap | Power | Two own non-king pieces of different types trade squares. No pawn may land on row 1 or 8. | `[a, b]` |
| Retreat | Power | An own non-king, non-promoted piece moves to its `home` square, which must be empty and not where it stands. | `[from]` |
| Wall | Power | Put a wall on an empty square. `until = p+4`: it blocks two opponent turns, and is removed as the placer's second following turn ends. | `[sq]` |
| Twin March | Power | Two different own pawns each move one square forward to an empty square, resolved in the order chosen (so a front doubled pawn can clear the way). Neither may reach the last row. | `[fromA, fromB]` |
| Revive | Rare, replaces move | An own captured, never-promoted knight or bishop returns to its own `home` square, which must be empty. | `[homeSq]` |
| Second Wind | Rare, replaces move | Two ordinary moves by different pieces. The second may not capture. The first must leave the own king safe. | none; uses `move`, `move2` |

### Interactions
- **Shielded pieces** still move, attack, defend and block. Enemy captures of them are simply not legal, including by a king.
- **Frozen pieces** still attack, defend, give check and can be captured. Freezing a checker does not answer the check. A king may not step onto a square a frozen piece attacks.
- **Walls** affect both players: nothing may land on one, and sliders, pawn steps, castling paths and strides cannot pass. Knights jump them. Walls block attack lines, so they can answer a slider's check. A walled en passant square cannot be entered.
- **Wall expiry** is part of the placer's turn: the placer must leave their king safe with the wall gone. If it uncovers a check on the opponent during an ordinary turn, that is a normal check and may be mate.
- **Castling** is an ordinary move, allowed after Shield, Freeze or Sidestep and in Second Wind, where it counts as moving both king and rook. King's start, transit and landing squares are tested on the board at that moment. Never by card.
- **En passant:** any pawn that double-stepped this turn (ordinary, or either half of Second Wind) may be captured en passant on the next turn only. Keep a list, since Second Wind can create two. The passed square must still be empty. If the pawn is shielded, no.
- **Double step:** any pawn on its own second row may double-step, however it got there.
- **Promotion:** only by an ordinary move (including Second Wind's). It sets `promoted = true` and keeps the piece `id`. Captured promoted pieces cannot be Revived.
- **Home square:** each piece's square at setup, fixed for life. A knight or bishop may return only to its own.

## 4. End of game

Judge the player to move, using the cards already in hand:
- **Has a legal turn** (ordinary or card): game continues. If in check with no ordinary answer, set `cardOnly = true` and show "Check. Only a card can save you."
- **No legal turn, in check:** checkmate. **No legal turn, not in check:** stalemate, draw. A player with no ordinary move who holds a playable card is not stalemated and must play it.
- **Automatic draws**, checked after mate:
  - Threefold repetition. The key is pieces, side to move, castling rights, capturable en passant squares, effects with remaining plies, and both hands as sorted types.
  - 100 plies without a capture, pawn move or card.
  - Dead position: both hands empty and only K v K, K+N v K, K+B v K, or K+B v K+B with same-coloured bishops.
- **By choice:** resign (both modes); offer draw (friend mode only, the other player accepts or declines on the page). Online, resign gives up your own colour, and draw, like undo and rematch, is an ask the friend accepts or declines.

**Undo:** unlimited, also after the game ends. Friend mode takes back one turn. Solo takes back to the human's previous turn and cancels any computer thinking. Rebuilding from the seed restores deck order, so undo cannot re-roll a draw. No redo.

## 5. Engine API (`js/engine.js`)

Squares are 0-63, a1 = 0, h1 = 7, h8 = 63. State is plain JSON; `applyTurn` never mutates its input.

```
state = {
  board: [64 of null | {id, c:'w'|'b', t:'p|n|b|r|q|k', home, promoted}],
  turn, ply, castling:{wK,wQ,bK,bQ}, ep:[{sq, victimSq}],
  effects:[{kind:'shield'|'freeze', id, until} | {kind:'wall', sq, until}],
  hands:{w:[{uid,type}], b:[...]},            // oldest first
  decks:{common:[],rare:[]}, discards:{common:[],rare:[]}, rng,
  captured:{w:[],b:[]},                       // pieces that colour has lost
  pawnsTaken:{w,b}, halfmove, positions:{key:count},
  status:{over, result:'w'|'b'|'draw'|null, reason, inCheck, cardOnly}
}
turn = { card?:uid, targets?:[sq], move?:{from,to,promo?}, move2?:{from,to,promo?} }
```

- `newGame({seed})`, `fromFEN(fen, {hands, captured, effects, seed})` (tests). FEN homes: a piece on a standard home square of its type keeps it; others take a free standard home (bishops by square colour), else null. Missing trailing FEN fields default to `- - 0 1`.
- `applyTurn(state, turn) -> {state, events}`; throws on an illegal turn. Events for animation: `move, capture, promote, castle, card, wallUp, wallDown, revive, draw, drawLost, check, end`.
- `legalMoves(state)`: ordinary moves only.
- `cardInfo(state, uid) -> {playable, reason}`; `reason` is a short sentence for the UI.
- `cardTargets(state, uid, chosen) -> [sq]`: next squares that complete into at least one legal turn. Never offer a dead end.
- `cardMoves(state, uid, targets, move1?)`: legal ordinary moves after a quick card, or for Second Wind's first or second half.
- `blockedByCheckRule(state, uid, targets)`: moves barred only by rule 2b, so the UI can explain them.
- `hasLegalTurn(state)`: ordinary moves first, then cards, stop at the first found. `isAttacked(state, sq, byColour)`.
- `replay(seed, turns) -> state`. Saves are `{seed, turns}`, never whole states.
- Export pattern: `(function(root){ ... if (typeof module !== 'undefined') module.exports = api; else root.WizEngine = api; })(this)`.

## 6. Computer opponent (`js/ai.js`)

`think(state, level, onDone) -> cancel()`. Runs on the main thread in time slices; no Worker, so there is one code path.
- The search is a generator that yields before every node with remaining depth 2 or more; shallower nodes run as plain functions. The runner works for up to 10 ms, then continues with `setTimeout(0)`. Target: no block over 50 ms.
- Alpha-beta with iterative deepening, capture-first ordering, capture-only quiescence (max 6 plies). Use an internal fast make/undo that skips deck draws and repetition keys.
- The AI must never read `decks` or `rng`. It may read both hands.
- Evaluation in centipawns: material 100/320/330/500/900, piece-square tables, king shelter, passed pawns, +35 per common and +70 per rare in hand, +15 for an odd pawn count. Captures in the search add the matching card value.

| Level | Depth | Time cap | Behaviour |
|---|---|---|---|
| Easy | 1 + quiescence | 0.3 s | Random noise of ±80 per move; considers cards on about 1 turn in 3 |
| Medium (default) | 2 + quiescence | 1 s | Considers cards every turn |
| Hard | up to 4 + quiescence | 2.5 s | As Medium, and checks its best 3 turns against the opponent's shortlisted card replies |

Show every computer turn for at least 500 ms after the human's.

**When it uses a card.** Build a shortlist, score it with the same search as ordinary moves, and play the card only if it beats the best ordinary move by the card's holding value: Quick 40, Power 60, Rare 120. Halve that with a full hand. Ignore it if the ordinary move loses 300 or more, or is mated. If `cardOnly`, every level plays its best legal card turn.

Shortlist per card, each entry fully legal:
- Shield: own attacked pieces, best 3 by value, each with the top 8 ordinary moves.
- Freeze: enemy P/N/B attacking or defending something, best 3, each with the top 8 moves.
- Sidestep: every legal sidestep with the top 6 moves. Royal Stride: all.
- Leap, Swap, Retreat, Twin March, Revive: all legal, keep the best 8 by static evaluation.
- Wall: squares between an enemy slider and the own K, Q or R, squares in front of advanced enemy pawns, and squares beside the enemy king; keep the best 6.
- Second Wind: top 8 first moves, each with the best 5 second moves by static evaluation.

Cards inside the tree are not searched (except Hard's reply check). Before scoring a node as mate or stalemate, call `hasLegalTurn`; if a card saves the player, score it statically with +150 for the attacker.

## 7. Interface

### Layout
- **Desktop (900px and up):** two columns centred, max 1120px. Left: the board, `min(100vh - 150px, 640px)`, with a slim player bar above (opponent) and below (you) showing name, captured pieces and turn marker. Right, 340px: opponent's hand, status and prompt box, scrollable turn list, your hand, then buttons Undo, Rules, Menu.
- **Phone (390 x 664 visible, must fit without scrolling; support 360 wide):** top bar 44px (title, Undo, Rules, Menu); opponent bar with 3 compact card chips, 52px; board, full width minus 12px gutters; your bar 32px; prompt strip 48px, fixed height so the board never shifts; your hand, three equal cards about 116 x 104px. The turn list is in Menu.
- The human is at the bottom in solo. Friend mode: White at the bottom, with a "Turn the board each turn" setting (default off). Card text always stays upright.
- Empty hand slots are drawn as faint outlines reading "Capture to earn". Show deck counts and "1 pawn towards a card" in the player bar.

### Moving and playing cards
- Move: tap a piece then a square, or drag (pointer events). Tapping another own piece reselects. Promotion opens a 4-piece picker beside the square.
- Card: tap it. It lifts, the prompt says what to do ("Choose a pawn to sidestep") with a Cancel button, and legal targets light up. Later steps show only squares from `cardTargets`.
- Quick cards: after targeting, the board previews the result, the card is marked "Ready", and the prompt says "Now make your move". Nothing is committed until the move. Power cards commit on the last target; Undo covers slips.
- Second Wind: the first move previews, the moved piece is marked, then the second commits. The prompt names the step.
- Cancel at any time before commit: the Cancel button, tapping the card again, or Escape. Tapping an unlit square clears only the last step.
- Tapping an unplayable card or an opponent's card shows its full text, and for your own the `reason`, in the prompt. It never fails silently.
- On touch, show the pressed square enlarged 1.3x above the finger while dragging.

### Marks (never colour alone)
- Selected square: saffron fill. Legal move: ink dot. Capture: ink ring. Card target: saffron dashed outline with corner ticks.
- Move barred by the no-check rule: hollow dot with a slash; tapping says "That gives check. Card turns can't."
- Last turn: both squares tinted. King in check: crimson square and the word "Check" in the prompt.
- Shield: small shield badge on the piece. Freeze: ice-crystal badge and pale tint. Wall: brick block filling the square with the number of opponent turns left (2, 1, then 0 as "last turn").
- Card draws fly from the capture square to the hand (350 ms). Moves 180 ms. Under `prefers-reduced-motion`, no movement.

### Panels
- **New game** (first load, and from Menu): Solo, Two players or Online (create a room with a side choice, or join with a code; a lobby panel shows the code and invite link until the friend joins); for solo, level and side (White, Black, Random); Start. If a game is under way, the panel says "This ends the current game" above the Start button; no second dialog. It remembers the last choices.
- **Rules:** a side drawer on desktop, a full-screen sheet on phone. Sections: How it works (5 lines), Earning cards, The three limits (cards never capture; never check; one per turn), all 11 cards with their artwork, and Basic chess moves.
- **Game over:** a banner over the board's lower third with the result, reason, New game, Undo and View board. The board stays visible.
- Panels are `<dialog>` or focus-trapped elements, closed by Escape and a visible Close button.

### Access
Squares are buttons in a grid with labels such as "e4, white knight, shielded". Arrow keys move focus, Enter selects, 1-3 choose cards. A polite live region reads each turn and prompt. Touch targets are 44px (board squares may be about 43px on phones). Text is at least 13px. Minimum contrast 4.5:1.

### Visual style
A jousting-day tournament: heraldic pennants on a deep wine ground. One palette in both light and dark themes.
- Colours: ground `#4A0F2E`, panels `#5E1A3E`, text `#FFF1E6`; board light `#FFE3D1`, dark `#DE8B7C`; ink `#2A0A1C`; saffron `#FFC02E`; sky `#86CDF5`; crimson `#C4002B`.
- Type: "Grenze Gotisch" 700 for the title, card names and result only; "Figtree" for everything else (Google Fonts, falling back to Georgia and system-ui).
- Cards are swallow-tailed pennants (a V-notch in the bottom edge, via clip-path): Quick is saffron, Power is sky, Rare is white with a saffron border. Each has its kind in words, a single bold SVG symbol, its name and a line of up to 6 words. Text on cards is ink.
- Pieces are original flat inline SVG (`<symbol>` + `<use>`, 45-unit viewBox) with recognisable Staunton outlines: white `#FFFFFF` with a 2-unit ink outline, black `#2A0A1C` with a thin `#FFE3D1` inner line. Do not use Unicode glyphs; phones may render the pawn as an emoji.
- No emoji, gradients, sound or capital-letter labels.

## 8. Page and state

- Static files only, relative paths, plain `<script defer>`; no bundler, modules, alert, confirm or prompt. The only outside request is the Google Fonts stylesheet; the game must work if it fails. Online play is the exception: `peer.js` loads the vendored PeerJS (`js/vendor/peerjs-1.5.5.min.js`) only when a room is used, and it talks to the PeerJS broker and STUN/TURN servers.
- `<title>WizChess</title>`, then `<meta name="claude:search">` with 2-4 plain sentences describing the game, then a width=device-width viewport tag.
- Saved session: `{v:1, seed, turns, ending, mode, level, side, flip, screen}`. `ending` is null, or `{result, reason}` for a resignation or agreed draw, which are not turns; Undo clears it first. A half-chosen card is not saved.
- Reload: register `window.claude?.hot?.snapshot(() => session)`. Boot with `window.claude?.hot?.ready ? window.claude.hot.ready(start) : start(window.claude?.hot?.data ?? {})`.
- `start(data)` uses `data` if it has `v:1`, else localStorage key `wizchess.v1`, else shows New game. All localStorage access is in try/catch. If `replay` throws, discard the save and show New game. If it is the computer's turn after restoring, start thinking.

## 9. Files

| File | Holds |
|---|---|
| `index.html` | Markup, SVG symbols, panels, script tags in the order below |
| `css/style.css` | All styles |
| `js/cards.js` | Card data only: type, name, kind, deck, count, short text, full text, prompts |
| `js/engine.js` | Section 5. No DOM, no timers, no `Math.random` |
| `js/ai.js` | Section 6. Its own RNG; no DOM |
| `js/net.js` | Online session rules: host-authoritative turns, asks, rejoin. No DOM |
| `js/peer.js` | PeerJS connection, room codes, invite links |
| `js/ui.js` | Rendering, input, animation, panels |
| `js/main.js` | Session, boot, save and restore, connects UI, engine and AI |
| `test/engine.test.js`, `test/ai.test.js`, `test/net.test.js` | Run with `node --test`; not published |

`cards.js` and `ai.js` use the same dual export as the engine. In Node, `engine.js` requires `./cards.js`.

## 10. Required tests

**Chess (empty hands)**
1. Perft, start position: 20, 400, 8902. Kiwipete `r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1`: 48, 2039, 97862. `8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1`: 14, 191, 2812. `r3k2r/Pppp1ppp/1b3nbN/nP6/BBP1P3/q4N2/Pp1P2PP/R2Q1RK1 w kq - 0 1`: 6, 264, 9467.
2. Fool's mate is checkmate. `7k/5Q2/6K1/8/8/8/8/8 b` is stalemate. Threefold, 100-ply and each dead position draw; K v K with a card in hand does not.

**Mate with cards**

3. `4R1k1/5ppp/8/8/8/8/8/6K1 b`: mate with an empty hand or with Shield. With Wall: not over, `cardOnly`, and the only Wall target is f8.
4. `6rk/5Npp/8/8/8/8/8/6K1 b`: still mate holding Wall or Freeze.
5. The stalemate position in test 2 with Black holding Wall: not over, no ordinary moves, a Wall turn is legal.
6. A mating capture of a rook ends the game with no cards drawn by either side.

**Card limits**

7. For 200 seeded random games, every card turn ends with neither king attacked and the opponent having an ordinary move; no card captures; hands never exceed 3; total cards stay 33; two kings always exist; `replay` reproduces the final state; `applyTurn` leaves its input unchanged.
8. `n6k/5Q2/6K1/8/8/8/P7/8 w` with Freeze on a8: a2-a3 is refused (stalemate); Qf1 is allowed.
9. A quick card followed by a checking move is refused, and the same move without the card is legal. `blockedByCheckRule` lists it.
10. A second card in one turn, a card not in hand, and the opponent's card all throw.

**Each card**

11. Shield: capture refused by a piece, a king and en passant; ends after one opponent turn; follows a moved piece; king is not a target.
12. Freeze: target cannot move, or be moved by Swap, Retreat, Leap, Sidestep or Twin March; it still gives check and guards squares; R, Q, K are not targets; ends on time.
13. Sidestep: no wrap from a-file to h-file; blocked by a piece or wall; that pawn cannot then move; can block a check before an unrelated move.
14. Royal Stride: refused through or onto an attacked, occupied or walled square, and along a checking slider's line; works from check; ends castling rights; is not treated as castling.
15. Leap: needs something to jump; cannot land on a piece or wall; refused for N, P, K.
16. Swap: same types, a king, or a pawn onto row 1 or 8 refused; a swapped rook loses its castling right.
17. Retreat: refused if home is occupied, walled or current, or the piece is promoted; the returned rook has no castling right; a returned pawn may double-step.
18. Wall: active for exactly two opponent turns; blocks sliders, pawn double steps and castling, not knight jumps; both players affected; the placer cannot end the expiry turn with their own king exposed; expiry may give check on an ordinary turn but not on a card turn.
19. Twin March: needs two pawns; stacked pawns work front first only; the last row is refused; no en passant results.
20. Revive: returns the exact piece to its own home; refused if that is occupied or walled, for promoted pieces, rooks and queens; may block a check.
21. Second Wind: same piece twice refused (including king or rook after castling); second-move capture refused; first-move capture earns a card; two double steps give two en passant chances; first move leaving the own king attacked is refused.

**Earning**

22. N/B/R/Q capture draws 1; 1st pawn 0, 2nd pawn 1; losing R or Q gives a rare; losing a promoted queen gives a rare; a card drawn this turn is not usable until the next.
23. Full hand: common skipped with the deck unchanged; rare replaces the oldest common; three rares skip. Empty deck reshuffles its discards; both empty draws nothing.

**Computer**

24. Every level returns a legal turn from 50 random mid-game states and finds the saving card in test 3. Medium and Hard find a mate in 1.
25. Changing `decks` and `rng` does not change the Hard result at a fixed depth. `cancel()` stops `onDone`. The longest slice is logged and under 50 ms on a normal laptop.

**In the browser:** no console errors; no sideways overflow at 360 and 390px; 390 x 664 fits without scrolling; reload mid-game restores the game; every card can be played and cancelled by touch and by keyboard.
