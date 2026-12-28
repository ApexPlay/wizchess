/* WizChess card data. No logic.
 * Online play replays {seed, turns} on two devices: raise PROTO in net.js
 * whenever the messages, the engine or the cards change in a way that alters replay. */
(function (root) {
  'use strict';
  function card(type, name, kind, count, short, text, prompts) {
    return { type: type, name: name, kind: kind, deck: kind === 'rare' ? 'rare' : 'common',
      count: count, short: short, text: text, prompts: prompts };
  }
  var list = [
    card('shield', 'Shield', 'quick', 3, 'Your piece cannot be captured',
      'Choose one of your pieces (not the king). It cannot be captured until your opponent has had a turn. Then make your move.',
      ['Choose a piece to shield', 'Now make your move']),
    card('freeze', 'Freeze', 'quick', 3, 'An enemy piece cannot move',
      'Choose an enemy pawn, knight or bishop. It cannot be moved until your opponent has had a turn. It still attacks and defends. Then make your move.',
      ['Choose an enemy piece to freeze', 'Now make your move']),
    card('sidestep', 'Sidestep', 'quick', 3, 'A pawn steps sideways first',
      'Move one of your pawns one square left or right to an empty square. Then make your move with a different piece.',
      ['Choose a pawn to sidestep', 'Choose where it steps', 'Now make your move']),
    card('stride', 'Royal Stride', 'quick', 3, 'Your king moves two squares',
      'Your king moves exactly two squares in a straight line. Both squares must be empty and unattacked. This is your move. You may use it while in check.',
      ['Choose where your king strides']),
    card('leap', 'Leap', 'power', 3, 'Jump over pieces and walls',
      'Your bishop, rook or queen moves along its line to an empty square, passing over at least one piece or wall. Uses your turn.',
      ['Choose a bishop, rook or queen', 'Choose where it lands']),
    card('swap', 'Swap', 'power', 3, 'Two of your pieces trade places',
      'Two of your pieces of different types (not the king) trade squares. No pawn may land on the first or last row. Uses your turn.',
      ['Choose the first piece', 'Choose the piece to trade with']),
    card('retreat', 'Retreat', 'power', 3, 'Send a piece back home',
      'Move one of your pieces (not the king or a promoted piece) back to its own starting square, which must be empty. Uses your turn.',
      ['Choose a piece to send home']),
    card('wall', 'Wall', 'power', 3, 'Block a square for a while',
      'Put a wall on an empty square. It blocks everything except knight jumps for two of your opponent\'s turns. Uses your turn.',
      ['Choose a square for the wall']),
    card('march', 'Twin March', 'power', 3, 'Two pawns each step forward',
      'Two of your pawns each move one square forward, in the order you choose. Neither may reach the last row. Uses your turn.',
      ['Choose the first pawn', 'Choose the second pawn']),
    card('revive', 'Revive', 'rare', 3, 'Bring back a knight or bishop',
      'A captured knight or bishop of yours (never a promoted one) returns to its own starting square, which must be empty. Uses your turn.',
      ['Choose a home square']),
    card('secondwind', 'Second Wind', 'rare', 3, 'Make two moves this turn',
      'Make two moves with two different pieces. The second may not capture, and the first must leave your king safe.',
      ['Make your first move', 'Make your second move'])
  ];
  var byType = {};
  list.forEach(function (c) { byType[c.type] = c; });
  var api = { list: list, byType: byType };
  if (typeof module !== 'undefined') module.exports = api; else root.WizCards = api;
})(this);
