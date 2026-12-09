/**
 * ESLint preset for PgBuddy's canonical LINQ syntax.
 *
 * Usage:
 *   { "extends": ["pgbuddy/eslint"] }
 */
const deprecated = (selector, message) => ({
  selector,
  message,
});

module.exports = {
  rules: {
    "no-restricted-syntax": [
      "warn",
      deprecated(
        "CallExpression[callee.property.name='where'][arguments.0.type='ObjectExpression']",
        "Use where((row) => row.field.eq(value)) instead of an object condition."
      ),
      deprecated(
        "CallExpression[callee.property.name='where'][arguments.0.type='ArrayExpression']",
        "Use where((row) => predicate) with and()/or() instead of a condition array."
      ),
      deprecated(
        "CallExpression[callee.property.name='orderBy'][arguments.0.type='ArrayExpression']",
        "Use orderBy((row) => [row.status, row.created_at.desc()]) instead of a sort array."
      ),
      deprecated(
        "CallExpression[callee.property.name='select'][arguments.0.type='ArrayExpression']",
        "Use select((row) => ({ id: row.id })) instead of a column list."
      ),
      deprecated(
        "CallExpression[callee.property.name='groupBy'][arguments.0.type='ArrayExpression']",
        "Use groupBy((row) => row.column).select((g) => ...) instead of a column list."
      ),
      deprecated(
        "CallExpression[callee.property.name='aggregate'][arguments.0.type='ObjectExpression']",
        "Use aggregate((a) => ({ count: a.count() })) instead of an options object."
      ),
      deprecated(
        "CallExpression[callee.property.name='whereRelated']",
        "Use where((row) => row.relation.any(...)) instead of whereRelated()."
      ),
      deprecated(
        "CallExpression[callee.property.name='whereMissing']",
        "Use where((row) => row.relation.none()) instead of whereMissing()."
      ),
      deprecated(
        "CallExpression[callee.property.name='whereEvery']",
        "Use where((row) => row.relation.all(...)) instead of whereEvery()."
      ),
      deprecated(
        "CallExpression[callee.name='andJoin']",
        "Use and(...) for join conditions instead of andJoin()."
      ),
      deprecated(
        "CallExpression[callee.name='orJoin']",
        "Use or(...) for join conditions instead of orJoin()."
      ),
      deprecated(
        "CallExpression[callee.property.name=/^(innerJoin|leftJoin|rightJoin|fullJoin)$/][arguments.0.type='Literal']",
        "Use a table object for joins: innerJoin(posts, ({ users, posts }) => ...)."
      ),
    ],
  },
};
