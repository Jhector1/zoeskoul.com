import ts from "typescript";

/** Read the shared site identity as data. Never import or execute generated code. */
export function initialGeneratedProjectTitle(input: Readonly<{
  baseVersion: number;
  currentTitle: string;
  siteSource?: string;
}>): string | undefined {
  if (input.baseVersion !== 0 || input.currentTitle !== "New project" ||
      !input.siteSource || input.siteSource.length > 65_536) return undefined;
  const file = ts.createSourceFile("site.ts", input.siteSource, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const declarations: ts.VariableDeclaration[] = [];
  for (const statement of file.statements) {
    if (!ts.isVariableStatement(statement) || !(statement.declarationList.flags & ts.NodeFlags.Const) ||
        !statement.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.ExportKeyword)) continue;
    for (const declaration of statement.declarationList.declarations) {
      if (ts.isIdentifier(declaration.name) && declaration.name.text === "site") declarations.push(declaration);
    }
  }
  if (declarations.length !== 1) return undefined;
  let value = declarations[0]!.initializer;
  while (value && (ts.isParenthesizedExpression(value) || ts.isAsExpression(value) || ts.isSatisfiesExpression(value))) value = value.expression;
  if (!value || !ts.isObjectLiteralExpression(value)) return undefined;
  let name: string | undefined;
  for (const property of value.properties) {
    // Dynamic object keys or spreads could override the declared identity.
    if (ts.isSpreadAssignment(property) || ts.isComputedPropertyName(property.name)) return undefined;
    const key = property.name;
    if ((!ts.isIdentifier(key) && !ts.isStringLiteral(key)) || key.text !== "name") continue;
    if (name !== undefined || !ts.isPropertyAssignment(property) ||
        (!ts.isStringLiteral(property.initializer) && !ts.isNoSubstitutionTemplateLiteral(property.initializer))) return undefined;
    name = property.initializer.text;
  }
  const title = name?.trim();
  if (!title || title.length > 100 || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(title) ||
      /^(?:new project|my website|zo[eé] ?build)$/iu.test(title)) return undefined;
  return title;
}
