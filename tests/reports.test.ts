import request from 'supertest';
import { app } from '../src/app.js';
import { closeDB, dbConnection } from '../src/db/mongo.js';
import { AuthTokenModel } from '../src/db/Models/Auth.js';
import { MediaModel } from '../src/db/Models/Media.js';
import { UserSchema } from '../src/db/Models/User.js';

const apiUrl = '/api/v1';
const reportsUrl = `${apiUrl}/reports`;
const testUser = {
  user: 'reports-test',
  password: 'reports-test',
  email: 'reports-test@example.com'
};

let token = '';
let owner = '';

async function cleanUp(): Promise<void> {
  const users = await UserSchema.find({ user: testUser.user }).exec();
  const ownerIds = users.map((user) => user._id.toString());

  await MediaModel.deleteMany({
    $or: [
      { owner: { $in: ownerIds } },
      { name: { $regex: '^Report Test' } }
    ]
  }).exec();

  const tokenFilters: Record<string, unknown>[] = [{ owner: { $in: ownerIds } }];
  if (token) tokenFilters.push({ token });

  await AuthTokenModel.deleteMany({ $or: tokenFilters }).exec();
  await UserSchema.deleteMany({ user: testUser.user }).exec();
}

function media(
  suffix: string,
  mediaType: string,
  completedDate: string,
  score: number
) {
  return {
    owner,
    name: `Report Test ${suffix}`,
    completedDate: new Date(completedDate),
    score,
    poster: `https://example.com/${suffix.toLowerCase().replace(/\s+/g, '-')}.jpg`,
    mediaType,
    language: 'english',
    comment: 'report test fixture'
  };
}

describe('Reports Endpoint -> /api/v1/reports', () => {
  beforeAll(async () => {
    await dbConnection();
    await cleanUp();

    const registration = await request(app)
      .post(`${apiUrl}/auth/register`)
      .send(testUser)
      .set('Accept', 'application/json');

    if (registration.status !== 201 || !registration.body.token) {
      throw new Error(`Unable to register report user (status ${registration.status}).`);
    }

    token = registration.body.token as string;

    const user = await UserSchema.findOne({ user: testUser.user }).exec();
    if (!user) {
      throw new Error('Unable to find the report test user.');
    }
    owner = user._id.toString();

    await MediaModel.insertMany([
      media('Movie A', 'movie', '2026-01-15T00:00:00.000Z', 8),
      media('Movie B', 'movie', '2026-03-10T00:00:00.000Z', 0),
      media('Movie C', 'movie', '2026-03-20T00:00:00.000Z', 10),
      media('Serie A', 'serie', '2026-02-05T00:00:00.000Z', 6),
      media('Book A', 'book', '2025-12-31T00:00:00.000Z', 9),
      media('Anime A', 'anime', '2027-01-01T00:00:00.000Z', 7),
      media('Movie D', 'movie', '2026-03-10T23:30:00.000Z', 4),
      media('Serie B', 'serie', '2026-12-31T23:59:59.000Z', 5),
      media('Movie E', 'movie', '2026-06-01T00:00:00.000Z', 0)
    ]);
  });

  afterAll(async () => {
    await cleanUp();
    await closeDB();
  });

  it('returns 401 without an auth token', async () => {
    const response = await request(app).get(`${reportsUrl}?year=2026`);

    expect(response.status).toBe(401);
  });

  it('aggregates a full year with zero-filled monthly periods', async () => {
    const response = await request(app)
      .get(`${reportsUrl}?year=2026`)
      .set('Authorization', `Bearer ${token}`);

    expect(response.status).toBe(200);
    expect(response.body.range).toEqual({ from: '2026-01-01', to: '2026-12-31' });
    expect(response.body.mediaType).toBeNull();
    expect(response.body.total).toBe(7);
    expect(response.body.averageScore).toBe(6.6);

    expect(response.body.periods).toHaveLength(12);
    expect(response.body.periods[0]).toEqual({
      period: '2026-01',
      count: 1,
      averageScore: 8
    });
    expect(response.body.periods[1]).toEqual({
      period: '2026-02',
      count: 1,
      averageScore: 6
    });
    expect(response.body.periods[2]).toEqual({
      period: '2026-03',
      count: 3,
      averageScore: 7
    });
    expect(response.body.periods[3]).toEqual({
      period: '2026-04',
      count: 0,
      averageScore: null
    });
    expect(response.body.periods[5]).toEqual({
      period: '2026-06',
      count: 1,
      averageScore: null
    });
    expect(response.body.periods[11]).toEqual({
      period: '2026-12',
      count: 1,
      averageScore: 5
    });

    expect(response.body.mostActive).toEqual({
      granularity: 'month',
      value: '2026-03',
      count: 3
    });

    expect(response.body.topRated).toHaveLength(3);
    expect(response.body.topRated.map((item: any) => item.name)).toEqual([
      'Report Test Movie C',
      'Report Test Movie A',
      'Report Test Serie A'
    ]);
    expect(response.body.topRated[0]).toEqual(
      expect.objectContaining({
        score: 10,
        mediaType: 'movie',
        completedDate: '2026-03-20'
      })
    );

    expect(response.body.byMediaType).toEqual([
      { mediaType: 'movie', count: 5, averageScore: 7.33 },
      { mediaType: 'serie', count: 2, averageScore: 5.5 }
    ]);
  });

  it('uses day granularity and monthly periods for a custom range', async () => {
    const response = await request(app)
      .get(`${reportsUrl}?from=2026-03-01&to=2026-03-31`)
      .set('Authorization', `Bearer ${token}`);

    expect(response.status).toBe(200);
    expect(response.body.range).toEqual({ from: '2026-03-01', to: '2026-03-31' });
    expect(response.body.total).toBe(3);
    expect(response.body.averageScore).toBe(7);
    expect(response.body.periods).toEqual([
      { period: '2026-03', count: 3, averageScore: 7 }
    ]);
    expect(response.body.mostActive).toEqual({
      granularity: 'day',
      value: '2026-03-10',
      count: 2
    });
    expect(response.body.topRated.map((item: any) => item.score)).toEqual([10, 4]);
    expect(response.body.byMediaType).toEqual([
      { mediaType: 'movie', count: 3, averageScore: 7 }
    ]);
  });

  it('treats range boundaries as inclusive and spans months chronologically', async () => {
    const response = await request(app)
      .get(`${reportsUrl}?from=2025-12-01&to=2026-02-28`)
      .set('Authorization', `Bearer ${token}`);

    expect(response.status).toBe(200);
    expect(response.body.total).toBe(3);
    expect(response.body.averageScore).toBe(7.67);
    expect(response.body.periods).toEqual([
      { period: '2025-12', count: 1, averageScore: 9 },
      { period: '2026-01', count: 1, averageScore: 8 },
      { period: '2026-02', count: 1, averageScore: 6 }
    ]);
    expect(response.body.mostActive).toEqual({
      granularity: 'day',
      value: '2025-12-31',
      count: 1
    });
    expect(response.body.topRated.map((item: any) => item.name)).toEqual([
      'Report Test Book A',
      'Report Test Movie A',
      'Report Test Serie A'
    ]);
    expect(response.body.byMediaType).toEqual([
      { mediaType: 'book', count: 1, averageScore: 9 },
      { mediaType: 'movie', count: 1, averageScore: 8 },
      { mediaType: 'serie', count: 1, averageScore: 6 }
    ]);
  });

  it('filters by media type and returns a single breakdown row', async () => {
    const response = await request(app)
      .get(`${reportsUrl}?year=2026&mediaType=movie`)
      .set('Authorization', `Bearer ${token}`);

    expect(response.status).toBe(200);
    expect(response.body.mediaType).toBe('movie');
    expect(response.body.total).toBe(5);
    expect(response.body.averageScore).toBe(7.33);
    expect(response.body.periods).toHaveLength(12);
    expect(response.body.periods[0]).toEqual({
      period: '2026-01',
      count: 1,
      averageScore: 8
    });
    expect(response.body.periods[2]).toEqual({
      period: '2026-03',
      count: 3,
      averageScore: 7
    });
    expect(response.body.mostActive).toEqual({
      granularity: 'month',
      value: '2026-03',
      count: 3
    });
    expect(response.body.topRated.map((item: any) => item.name)).toEqual([
      'Report Test Movie C',
      'Report Test Movie A',
      'Report Test Movie D'
    ]);
    expect(response.body.byMediaType).toEqual([
      { mediaType: 'movie', count: 5, averageScore: 7.33 }
    ]);
  });

  it('returns an empty report for a filtered type with no matches', async () => {
    const response = await request(app)
      .get(`${reportsUrl}?year=2026&mediaType=book`)
      .set('Authorization', `Bearer ${token}`);

    expect(response.status).toBe(200);
    expect(response.body.total).toBe(0);
    expect(response.body.averageScore).toBeNull();
    expect(response.body.periods).toHaveLength(12);
    expect(response.body.periods.every((period: any) => period.count === 0)).toBe(true);
    expect(response.body.mostActive).toBeNull();
    expect(response.body.topRated).toEqual([]);
    expect(response.body.byMediaType).toEqual([
      { mediaType: 'book', count: 0, averageScore: null }
    ]);
  });

  it.each([
    ['missing period', ''],
    ['both period modes', 'year=2026&from=2026-01-01&to=2026-12-31'],
    ['only from', 'from=2026-01-01'],
    ['only to', 'to=2026-12-31'],
    ['from after to', 'from=2026-12-31&to=2026-01-01'],
    ['two-digit year', 'year=26'],
    ['invalid date', 'from=2026-02-30&to=2026-03-01'],
    ['invalid date format', 'from=2026/01/01&to=2026/12/31'],
    ['invalid media type', 'year=2026&mediaType=podcast']
  ])('returns 400 for %s', async (_label, query) => {
    const response = await request(app)
      .get(`${reportsUrl}?${query}`)
      .set('Authorization', `Bearer ${token}`);

    expect(response.status).toBe(400);
    expect(typeof response.body.message).toBe('string');
  });
});
