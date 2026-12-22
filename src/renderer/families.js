// The families of nodes and their colour: a variable of the stylesheet, so they follow the theme.
import { FAMILIES } from '../shared/ops.js';

const SLUG = { Make: 'make', Change: 'change', Combine: 'combine', 'Signal In': 'in', Math: 'math', Output: 'output' };
export const famColor = (id) => `var(--fam-${SLUG[id] ?? 'make'})`;
export const familyOf = (id) => FAMILIES.find((f) => f.id === id) ?? FAMILIES[0];
