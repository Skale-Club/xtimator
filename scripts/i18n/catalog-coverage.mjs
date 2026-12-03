import { relative } from 'node:path'
import ts from 'typescript'
import { buildInventory, projectRoot } from './catalog-audit.mjs'

const locales = ['en', 'pt', 'es']
const placeholderPattern = /(?<!\{)\{(\w+)\}(?!\})/g

export function placeholders(value) {
  return [...new Set(Array.from(value.matchAll(placeholderPattern), match => match[1]))].sort()
}

function location(node, root) {
  const file = node.getSourceFile()
  const { line } = file.getLineAndCharacterOfPosition(node.getStart(file))
  return { file: relative(root, file.fileName).replaceAll('\\', '/'), line: line + 1 }
}

function nameOf(node) {
  return node && (ts.isIdentifier(node) || ts.isStringLiteralLike(node)) ? node.text : undefined
}

function literals(node, checker) {
  while (node && (ts.isAsExpression(node) || ts.isSatisfiesExpression(node) || ts.isParenthesizedExpression(node))) {
    node = node.expression
  }
  if (!node) return undefined

  if (ts.isIdentifier(node)) {
    let symbol = checker.getSymbolAtLocation(node)
    if (symbol?.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol)
    const declaration = symbol?.valueDeclaration
    if (declaration && ts.isVariableDeclaration(declaration)) return literals(declaration.initializer, checker)
    return undefined
  }
  if (ts.isPropertyAccessExpression(node)) {
    const container = literals(node.expression, checker)
    if (!container || !ts.isObjectLiteralExpression(container)) return undefined
    const member = container.properties.find(property => nameOf(property.name) === node.name.text)
    if (member && ts.isPropertyAssignment(member)) return literals(member.initializer, checker)
    if (member && ts.isShorthandPropertyAssignment(member)) {
      const declaration = checker.getShorthandAssignmentValueSymbol(member)?.valueDeclaration
      if (declaration && ts.isVariableDeclaration(declaration)) return literals(declaration.initializer, checker)
    }
    return undefined
  }
  return node
}

function catalogRows(expression, checker) {
  if (!ts.isCallExpression(expression) || expression.expression.getText() !== 'Object.fromEntries') return undefined
  const mapped = expression.arguments[0]
  if (!mapped || !ts.isCallExpression(mapped) || !ts.isPropertyAccessExpression(mapped.expression)
    || mapped.expression.name.text !== 'map') return undefined
  const rows = literals(mapped.expression.expression, checker)
  const project = mapped.arguments[0]
  if (!rows || !ts.isArrayLiteralExpression(rows) || !project || !ts.isArrowFunction(project)
    || !ts.isArrayLiteralExpression(project.body) || project.body.elements.length !== 2) return undefined
  const binding = project.parameters[0]?.name
  if (!binding || !ts.isArrayBindingPattern(binding)) return undefined
  const [keyIndex, valueIndex] = project.body.elements.map(element =>
    binding.elements.findIndex(column => ts.isBindingElement(column) && column.name.getText() === element.getText()),
  )
  if (keyIndex < 0 || valueIndex < 0) return undefined
  return rows.elements.map(row => {
    if (!ts.isArrayLiteralExpression(row)) return { source: row }
    return { source: row, key: row.elements[keyIndex], value: row.elements[valueIndex] }
  })
}

function loadCatalog(program, root) {
  const checker = program.getTypeChecker()
  const file = program.getSourceFiles().find(source => /(?:^|[\\/])i18n[\\/]translations\.ts$/.test(source.fileName))
  const catalog = { en: new Map(), pt: new Map(), es: new Map() }
  const problems = []
  const declaration = file?.statements
    .filter(ts.isVariableStatement)
    .flatMap(statement => [...statement.declarationList.declarations])
    .find(variable => variable.name.getText() === 'staticDict')
  const languages = literals(declaration?.initializer, checker)
  if (!languages || !ts.isObjectLiteralExpression(languages)) {
    throw new Error('lib/i18n/translations.ts must define staticDict as an object literal.')
  }

  for (const locale of locales) {
    const property = languages.properties.find(item => nameOf(item.name) === locale)
    if (!property && locale === 'en') continue
    if (!property || !ts.isPropertyAssignment(property)) {
      throw new Error('Missing staticDict locale ' + locale)
    }
    const seen = new Set()
    const entries = catalog[locale]
    collect(property.initializer)

    function record(keyNode, valueNode, source, localKeys) {
      const at = location(source, root)
      if (!keyNode || !valueNode || !(ts.isStringLiteralLike(keyNode) || ts.isIdentifier(keyNode))
        || !ts.isStringLiteralLike(valueNode)) {
        problems.push({ ...at, problem: locale + ' catalog keys and values must be text literals' })
        return
      }
      const { text: key } = keyNode
      const { text: value } = valueNode
      const previous = entries.get(key)
      const mismatch = placeholders(key).join(',') !== placeholders(value).join(',')
      if (!key.trim() || !value.trim()) problems.push({ ...at, key, problem: locale + ' entry is empty' })
      if (mismatch) problems.push({ ...at, key, problem: locale + ' entry changes placeholders' })
      if (localKeys.has(key)) problems.push({ ...at, key, problem: locale + ' contains a duplicate key in the same object' })
      else if (previous && previous.value !== value) {
        const original = previous.file + ':' + previous.line
        problems.push({ ...at, key, problem: locale + ' entry overrides a different value at ' + original })
      }
      localKeys.add(key)
      entries.set(key, { ...at, value })
    }

    function collect(expression) {
      const object = literals(expression, checker)
      const localKeys = new Set()
      const rows = object && catalogRows(object, checker)
      if (rows) {
        for (const { key, value, source } of rows) record(key, value, source, localKeys)
        return
      }
      if (!object || !ts.isObjectLiteralExpression(object) || seen.has(object)) {
        problems.push({ ...location(expression, root), problem: locale + ' catalog entries must be literal objects' })
        return
      }
      seen.add(object)
      for (const property of object.properties) {
        if (ts.isSpreadAssignment(property)) {
          collect(property.expression)
          continue
        }
        if (!ts.isPropertyAssignment(property)) {
          problems.push({ ...location(property, root), problem: locale + ' catalog keys and values must be text literals' })
          continue
        }
        record(property.name, property.initializer, property, localKeys)
      }
      seen.delete(object)
    }
  }
  return { catalog, problems, explicitEnglish: languages.properties.some(property => nameOf(property.name) === 'en') }
}

export function checkInventory(inventory, root = projectRoot) {
  const { catalog, problems, explicitEnglish } = loadCatalog(inventory.program, root)
  const placeholdersByUse = new Map()
  for (const use of inventory.uses) {
    if (!use.hasValues || !use.valueKeys) continue
    const id = use.file + ':' + use.line + ':' + use.column
    const names = placeholdersByUse.get(id) ?? new Set()
    for (const name of placeholders(use.key)) names.add(name)
    placeholdersByUse.set(id, names)
  }
  for (const use of inventory.uses) {
    const { key, file, line } = use
    const required = placeholders(key)
    const missing = locales.filter(locale => (locale !== 'en' || explicitEnglish) && !catalog[locale].has(key))
    if (!key.trim()) problems.push({ file, line, key, problem: 'English source is empty' })
    if (missing.length) problems.push({ file, line, key, problem: 'Missing catalog locales ' + missing.join(', ') })
    if (required.length && use.directlyRendered && !use.hasValues) {
      problems.push({ file, line, key, problem: 'Missing placeholder values ' + required.join(', ') })
    }
    if (use.hasValues && use.valueKeys) {
      const missingValues = required.filter(name => !use.valueKeys.includes(name))
      const names = placeholdersByUse.get(file + ':' + line + ':' + use.column)
      const extraValues = use.valueKeys.filter(name => !names.has(name))
      if (missingValues.length) {
        problems.push({ file, line, key, problem: 'Missing placeholder values ' + missingValues.join(', ') })
      }
      if (extraValues.length) {
        problems.push({ file, line, key, problem: 'Unexpected placeholder values ' + extraValues.join(', ') })
      }
    }
  }
  for (const { file, line, expression } of inventory.dynamic) {
    problems.push({ file, line, key: expression, problem: 'Translation key cannot be enumerated' })
  }
  for (const position of inventory.runtimeTranslate) {
    problems.push({ ...position, problem: 'Runtime UI translation endpoint' })
  }
  for (const { file, line, value, classification } of inventory.raw) {
    if (classification === 'product-copy') {
      problems.push({ file, line, key: value, problem: 'Untranslated JSX copy' })
    }
  }
  for (const { file, line, kind, expression, classification } of inventory.notifications) {
    if (classification === 'product-copy') {
      problems.push({ file, line, key: expression, problem: 'Untranslated notification ' + kind })
    }
  }
  for (const { file, line, expression } of inventory.staleNotices) {
    problems.push({ file, line, key: expression, problem: 'Notification translation must stay reactive' })
  }
  for (const { file, line, expression, classification } of inventory.errors) {
    if (classification === 'product-copy') {
      problems.push({ file, line, key: expression, problem: 'Untranslated error expression' })
    }
  }

  return { catalog, problems }
}

export function auditCatalog(root = projectRoot) {
  const inventory = buildInventory(root)
  return { inventory, ...checkInventory(inventory, root) }
}
