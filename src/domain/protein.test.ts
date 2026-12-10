import { describe, it, expect } from 'vitest';
import { BITE_GRAMS, PROTEIN_FOODS, portionItemName, portionLabel } from './protein';

describe('PROTEIN_FOODS', () => {
  it('includes tofu with firm-tofu values (about 12 g per 100 g)', () => {
    const tofu = PROTEIN_FOODS.find((f) => f.food === 'Tofu');
    expect(tofu).toBeDefined();
    expect(tofu!.portions.map((p) => p.grams)).toEqual([1, 3, 4, 6]);
  });

  it('has unique food names and positive protein for every portion', () => {
    const names = PROTEIN_FOODS.map((f) => f.food);
    expect(new Set(names).size).toBe(names.length);
    for (const f of PROTEIN_FOODS) for (const p of f.portions) expect(p.grams).toBeGreaterThan(0);
  });

  it('sizes piece foods by bites: 1 bite = Small, 2 = Medium, 3 = Large, 4 = Extra large', () => {
    expect(BITE_GRAMS).toBe(12);
    for (const name of ['Fish', 'Chicken', 'Goat (mutton)', 'Pork', 'Beef', 'Paneer', 'Tofu']) {
      const f = PROTEIN_FOODS.find((x) => x.food === name)!;
      expect(f.portions.map((p) => p.bites)).toEqual([1, 2, 3, 4]);
      expect(f.portions.map((p) => p.size)).toEqual(['Small', 'Medium', 'Large', 'Extra large']);
      const g = f.portions.map((p) => p.grams);
      for (let i = 1; i < g.length; i++) expect(g[i]).toBeGreaterThan(g[i - 1]);
    }
    const pork = PROTEIN_FOODS.find((x) => x.food === 'Pork')!;
    expect(pork.portions.map((p) => p.grams)).toEqual([3, 6, 9, 12]);
    expect(pork.portions[0].amount).toBe('about 12 g meat');
    expect(portionLabel(pork.portions[0])).toBe('Small · 1 bite');
    expect(portionLabel(pork.portions[2])).toBe('Large · 3 bites');
  });

  it('names logged items with the bite count; other foods are unchanged', () => {
    const pork = PROTEIN_FOODS.find((x) => x.food === 'Pork')!;
    expect(portionItemName(pork, pork.portions[0], 1)).toBe('Pork: 1 small piece (1 bite)');
    expect(portionItemName(pork, pork.portions[1], 3)).toBe('Pork: 3 medium pieces (2 bites each)');
    const dal = PROTEIN_FOODS.find((x) => x.food === 'Dal')!;
    expect(portionLabel(dal.portions[1])).toBe('Regular');
    expect(portionItemName(dal, dal.portions[1], 2)).toBe('Dal: 2 regular katori');
  });
});
