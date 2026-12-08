import { csvCell } from './csv';

describe('csvCell — CSV matn katagi (formula in’yeksiyasidan himoya)', () => {
  it.each(['=', '+', '-', '@', '\t', '\r'])(
    "«%j» bilan boshlansa — oldiga «'» (formula ochilmaydi)",
    (lead) => {
      const cell = csvCell(`${lead}1+1`);
      expect(cell.replace(/^"/, '').startsWith(`'${lead}`)).toBe(true);
    },
  );

  it("formula + ajratgich: «'» va qo‘shtirnoq, ichki qo‘shtirnoq ikkilanadi", () => {
    expect(csvCell('=HYPERLINK("http://x?"&A1;"bos")')).toBe(
      `"'=HYPERLINK(""http://x?""&A1;""bos"")"`,
    );
    expect(csvCell('-1')).toBe("'-1");
    expect(csvCell('a\rb')).toBe('"a\rb"');
  });

  it('«;», qo‘shtirnoq va qator ko‘chishi qo‘shtirnoqda; oddiy matn o‘zgarmaydi', () => {
    expect(csvCell('a;b')).toBe('"a;b"');
    expect(csvCell('7" planshet')).toBe('"7"" planshet"');
    expect(csvCell('1-qator\n2-qator')).toBe('"1-qator\n2-qator"');
    expect(csvCell('Simsiz quloqchin +1')).toBe('Simsiz quloqchin +1');
    expect(csvCell('')).toBe('');
  });

  it('vergul qoidasi: verguldan keyin formula belgisi bo‘lsa qo‘shtirnoqda, oddiy vergul — yo‘q', () => {
    expect(csvCell('Ali,=1+1')).toBe('"Ali,=1+1"');
    expect(csvCell('Ali, +998')).toBe('"Ali, +998"');
    expect(csvCell('Ali,@x')).toBe('"Ali,@x"');
    expect(csvCell('Ali, Vali')).toBe('Ali, Vali');
  });
});
