import assert from 'node:assert/strict';
import { createElement, type ComponentProps } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { TablePot } from '../src/app/components/poker/TablePot';

function expectPotRows(props: ComponentProps<typeof TablePot>, expected: string[]) {
  const html = renderToStaticMarkup(createElement(TablePot, props));
  assert.ok(html.includes(`>$${props.total}<`), 'the table still displays the exact total amount');
  const rows = Array.from(html.matchAll(/<li[^>]*>([^<]+)<\/li>/g), match => match[1]);
  assert.deepEqual(rows, expected);
}

const threePlayers = [
  { id: 0, chips: 750, isActive: true },
  { id: 1, chips: 0, isActive: true },
  { id: 2, chips: 850, isActive: true },
];

// Contributions 250 / 150 all-in / 150. The 100 still awaiting a call is
// included in the table total, with only one matched pot so far.
expectPotRows({
  total: 550,
  players: threePlayers,
  layers: [
    { amount: 450, eligiblePlayerIds: [0, 1, 2] },
    { amount: 100, eligiblePlayerIds: [0], isUncalled: true },
  ],
}, []);

// Contributions 450 / 150 all-in / 250 all-in / 200 folded / 350 / 300.
// The folded player's extra 50 stays in the first side pot, while the
// still-funded player's deficit does not split the second side pot.
// The unmatched 100 remains separate even with multiple side pots.
expectPotRows({
  total: 1700,
  players: [
    { id: 0, chips: 550, isActive: true },
    threePlayers[1],
    { id: 2, chips: 0, isActive: true },
    { id: 3, chips: 800, isActive: false },
    { id: 4, chips: 650, isActive: true },
    { id: 5, chips: 700, isActive: true },
  ],
  layers: [
    { amount: 900, eligiblePlayerIds: [0, 1, 2, 4, 5] },
    { amount: 250, eligiblePlayerIds: [0, 2, 4, 5] },
    { amount: 200, eligiblePlayerIds: [0, 2, 4, 5] },
    { amount: 150, eligiblePlayerIds: [0, 4, 5] },
    { amount: 100, eligiblePlayerIds: [0, 4] },
    { amount: 100, eligiblePlayerIds: [0], isUncalled: true },
  ],
}, ['Main Pot: $900', 'Side Pot 1: $450', 'Side Pot 2: $250']);

// Ordinary contributions 200 / 150 / 200 differ while the middle player
// can still act. Both matched layers belong to the same pot.
expectPotRows({
  total: 550,
  players: threePlayers.map(player => ({ ...player, chips: 800 })),
  layers: [
    { amount: 450, eligiblePlayerIds: [0, 1, 2] },
    { amount: 100, eligiblePlayerIds: [0, 2] },
  ],
}, []);

console.log('PASS live pots: pending calls, multiple all-in levels, matched folded chips and ordinary betting');
