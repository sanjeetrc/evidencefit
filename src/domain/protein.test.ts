import { describe, it, expect } from 'vitest';
import { PROTEIN_FOODS } from './protein';

describe('PROTEIN_FOODS', () => {
  it('includes tofu with firm-tofu values (about 12 g per 100 g)', () => {
    const tofu = PROTEIN_FOODS.find((f) => f.food === 'Tofu');
    expect(tofu).toBeDefined();
    expect(tofu!.portions.map((p) => p.grams)).toEqual([2, 3, 6]);
  });

  it('has unique food names and positive protein for every portion', () => {
    const names = PROTEIN_FOODS.map((f) => f.food);
    expect(new Set(names).size).toBe(names.length);
    for (const f of PROTEIN_FOODS) for (const p of f.portions) expect(p.grams).toBeGreaterThan(0);
  });
});
