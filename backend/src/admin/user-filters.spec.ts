import {
  chosenIds,
  plural,
  userFilterFrom,
  userFilterSql,
  usersQuery,
} from './user-filters';

describe('Users page filters', () => {
  it('reads a filter from a request, with safe defaults', () => {
    expect(userFilterFrom({})).toEqual({
      stage: 'all',
      q: '',
      reminded: 'any',
    });
    expect(
      userFilterFrom({ stage: 'unverified', q: '  asha ', reminded: 'never' }),
    ).toEqual({ stage: 'unverified', q: 'asha', reminded: 'never' });
    // Unknown values fall back; the reminder filter only for remindable stages.
    expect(userFilterFrom({ stage: 'drop table', reminded: 'x' })).toEqual({
      stage: 'all',
      q: '',
      reminded: 'any',
    });
    expect(userFilterFrom({ stage: 'empty', reminded: 'sent' }).reminded).toBe(
      'any',
    );
    expect(userFilterFrom({ q: 'x'.repeat(300) }).q).toHaveLength(100);
    expect(userFilterFrom({ q: ['a', 'b'] }).q).toBe('');
  });

  it('builds the page address back from a filter', () => {
    expect(usersQuery({ stage: 'all', q: '', reminded: 'any' })).toBe('');
    expect(
      usersQuery(
        { stage: 'incomplete', q: 'a&b', reminded: 'never' },
        { page: 2, msg: 'Done.', ok: '1' },
      ),
    ).toBe('stage=incomplete&q=a%26b&reminded=never&page=2&msg=Done.&ok=1');
  });

  it('takes ticked ids in any shape, drops junk and repeats', () => {
    expect(chosenIds(undefined)).toEqual([]);
    expect(chosenIds('cmabc123')).toEqual(['cmabc123']);
    expect(chosenIds(['a1', 'a1', 'b2'])).toEqual(['a1', 'b2']);
    // qs turns a long list into an object when it passes its array limit.
    expect(chosenIds({ 0: 'a1', 1: 'b2' })).toEqual(['a1', 'b2']);
    expect(chosenIds(['ok_1', "x' OR 1=1", 'a'.repeat(65), 5, null])).toEqual([
      'ok_1',
    ]);
  });

  it('counts in words', () => {
    expect(plural(1, 'account')).toBe('1 account');
    expect(plural(0, 'account')).toBe('0 accounts');
    expect(plural(1204, 'reminder email')).toBe('1,204 reminder emails');
  });

  it('binds the search as values, with LIKE wildcards escaped', () => {
    const sql = userFilterSql({ stage: 'all', q: '50%_A\\b', reminded: 'any' });
    expect(sql.text).not.toContain('50%');
    expect(sql.values).toEqual([
      '%50\\%\\_A\\\\b%',
      '%50\\%\\_A\\\\b%',
      '%50\\%\\_A\\\\b%',
      '50%_A\\B',
      '50%_A\\b',
    ]);
    // Names and emails match whatever the case.
    expect(sql.text).toContain('u."displayName" ILIKE');
    expect(sql.text).toContain('u."emailAlias" ILIKE');
  });

  it('adds the reminder filter only where reminders apply', () => {
    const never = userFilterSql({
      stage: 'unverified',
      q: '',
      reminded: 'never',
    });
    expect(never.text).toContain('NOT EXISTS (SELECT 1 FROM signup_reminders');
    const sent = userFilterSql({
      stage: 'incomplete',
      q: '',
      reminded: 'sent',
    });
    expect(sent.text).toContain('EXISTS (SELECT 1 FROM signup_reminders');
    expect(sent.text).not.toContain(
      'NOT EXISTS (SELECT 1 FROM signup_reminders',
    );
    const ignored = userFilterSql({ stage: 'empty', q: '', reminded: 'sent' });
    expect(ignored.text).not.toContain('signup_reminders');
  });
});
