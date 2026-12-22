// D1 Paid permits 1,000 SQL statements per Worker invocation, including each batch member.
const allowed = 1000;

/** Counts what one invocation really sends to D1, so long work can stop between
 * messages and leave the rest to the next run instead of failing halfway. */
export function meterStatements(database: D1Database) {
  let spent = 0;
  const originals = new WeakMap<D1PreparedStatement, D1PreparedStatement>();
  const reflect = (target: object, key: PropertyKey) => {
    const value = Reflect.get(target, key);
    return typeof value === 'function' ? value.bind(target) : value;
  };
  function wrap(statement: D1PreparedStatement): D1PreparedStatement {
    const wrapped = new Proxy(statement, { get(target, key) {
      if (key === 'bind') return (...values: unknown[]) => wrap(target.bind(...values));
      if (['all', 'first', 'run', 'raw'].includes(String(key))) spent += 1;
      return reflect(target, key);
    } });
    originals.set(wrapped, statement);
    return wrapped;
  }
  const db = new Proxy(database, { get(target, key) {
    if (key === 'prepare') return (sql: string) => wrap(target.prepare(sql));
    if (key === 'batch') return (statements: D1PreparedStatement[]) => {
      spent += statements.length;
      return target.batch(statements.map(statement => originals.get(statement) ?? statement));
    };
    return reflect(target, key);
  } });
  return { db, left: () => allowed - spent };
}
