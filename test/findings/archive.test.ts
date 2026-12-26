import {
  readMeasurements,
  readTable,
  resourceKey,
  sample,
  toRun,
} from 'src/findings/archive';

const SQL = `INSERT INTO \`urls\` VALUES
(1,'https://site.test','u','2025-03-26 16:06:07','2025-03-26 16:06:07');
INSERT INTO \`platforms\` VALUES
(2,'mobile','Mozilla/5.0 (Linux; Android 11) Gecko','p','2025-03-26','2025-03-26');
INSERT INTO \`pulses\` VALUES
(1,1,'a','b','2025-03-26 16:55:35','2025-03-26 16:55:35',NULL);
INSERT INTO \`heartbeats\` VALUES
(1,1,2,1,'2025-03-26 16:55:35','2025-03-26 16:55:35','slug-1'),
(2,1,2,1,'2025-03-26 17:55:35','2025-03-26 17:55:35','slug-2');
INSERT INTO \`cwv\` VALUES
(1,1,618,2942,1246,4067,16977,7199,0.12,618,'2025-03-26','2025-03-26'),
(2,2,0,0,0,0,0,0,0.00,0,'2025-03-26','2025-03-26');
`;

describe('archive', () => {
  it('keeps text with commas and brackets in one column', () => {
    expect(readTable(SQL, 'platforms')[0][2]).toBe(
      'Mozilla/5.0 (Linux; Android 11) Gecko',
    );
  });

  it('joins the backup and drops tests that never loaded the page', () => {
    expect(readMeasurements(SQL)).toEqual([
      {
        slug: 'slug-1',
        site: 'https://site.test',
        platform: 'mobile',
        at: '2025-03-26 16:55:35',
        metrics: { fcp: 2942, lcp: 4067, si: 7199, tbt: 618, cls: 0.12 },
      },
    ]);
  });

  it('samples the same runs whatever order they come in', () => {
    const [m] = readMeasurements(SQL);
    const all = Array.from({ length: 9 }, (_, i) => ({ ...m, slug: `s${i}` }));
    const a = sample(all, '2025-03-26', '2025-03-26', 3);
    expect(a).toHaveLength(3);
    expect(sample([...all].reverse(), '2025-03-26', '2025-03-26', 3)).toEqual(
      a,
    );
    expect(sample(all, '2025-03-27', '2025-03-28', 3)).toEqual([]);
  });

  it('treats new versions of a file as the same file', () => {
    expect(resourceKey('https://a.test/main-c88384fd5530b811.js?x=1')).toBe(
      resourceKey('https://a.test/main-0123456789abcdef.js?x=2'),
    );
  });

  it('keeps when each thing first loaded, without images', () => {
    const [m] = readMeasurements(SQL);
    const request = (url: string, resourceType: string, at: number) => ({
      url,
      resourceType,
      networkRequestTime: at,
      networkEndTime: at + 10,
      transferSize: 5,
    });
    const items = [
      request('https://a.test/x.js', 'Script', 90),
      request('https://a.test/x.js?again', 'Script', 30),
      request('https://a.test/pixel.gif', 'Image', 200),
    ];
    const report = { audits: { 'network-requests': { details: { items } } } };
    expect(toRun(m, report)).toMatchObject({
      end: 210,
      requests: 3,
      bytes: 15,
      loaded: { 'a.test/x.js': 30 },
    });
    expect(toRun(m, {})).toBeNull();
  });
});
