import { describe,expect,it } from 'vitest';
import { canonicalDate,DATE_FORMATS,dayKey,displayDate,parseInstant,temporalKey,utcDay } from './dates';
import { calendarDay,optionalDay } from './http';

describe('civil calendar vs UTC instants', () => {
  it.each(['02-29-1900','02-29-2100','11-31-2026','04-31-2026','00-10-2020','02-00-2024','04-30-0000','1-2-2026','12/31/2020','12-31','2026-12-31','2026-12-31T00:00:00Z',' 12-31-2026',123])('rejects %j on a day-only wire',v=>{
    expect(canonicalDate(v)).toBeNull(); expect(()=>calendarDay(v,'day')).toThrow();
  });
  it('does not guess days or coerce empty optional values',()=>{
    for(const value of ['',null,undefined])expect(optionalDay(value,'day')).toBeNull();
    expect(canonicalDate('02-03-2025')).toBe('02-03-2025');
    expect(canonicalDate('02-03-2025','DD-MM-YYYY')).toBe('03-02-2025');
    expect(displayDate('02-29-2000','DD-MM-YYYY')).toBe('29-02-2000');
    expect(canonicalDate('2036-02-29','YYYY-MM-DD')).toBe('02-29-2036');
    for(const day of ['02-29-2000','12-31-2026','01-01-2027','02-29-2400'])for(const fmt of DATE_FORMATS){
      expect(canonicalDate(displayDate(day,fmt),fmt)).toBe(day);
    }
    expect(dayKey('12-31-2026')<dayKey('01-01-2027')).toBe(true);
  });
  it('requires valid zoned instants and compares calendar and timed events chronologically',()=>{
    expect(parseInstant('2026-12-31T23:30:00-08:00')?.toISOString()).toBe('2027-01-01T07:30:00.000Z');
    expect(utcDay(parseInstant('2024-03-01T00:30:00+14:00')!)).toBe('02-29-2024');
    for(const invalid of ['2024-01-01','02-29-2024','2024-03-01T12:00:00','2023-02-29T12:00:00Z','2024-01-01T24:00:00Z'])expect(parseInstant(invalid)).toBeNull();
    const mixed=['01-01-2027','2026-12-31T22:01:00Z','12-31-2026'];
    expect(mixed.sort((a,b)=>temporalKey(a).localeCompare(temporalKey(b)))).toEqual(['12-31-2026','2026-12-31T22:01:00Z','01-01-2027']);
  });
});
