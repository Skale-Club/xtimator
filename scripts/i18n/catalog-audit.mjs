import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

export const projectRoot = fileURLToPath(new URL('../../', import.meta.url))
const sourceRoots = ['app', 'components', 'hooks', 'lib']
const separator = /\\/g
const translatorHooks = new Set(['useTranslation', 'useAppTranslation'])
const copyAttributes = new Set([
  'aria-label', 'aria-description', 'aria-valuetext', 'ariaLabel', 'alt', 'title', 'placeholder',
  'label', 'description', 'emptyMessage', 'tooltip', 'actionLabel', 'helpText', 'hint',
  'searchPlaceholder', 'savingLabel', 'saveLabel', 'emptyTitle', 'emptyDescription',
  'noResultsTitle', 'noResultsDescription',
])
const entities = {
  amp: '&',
  apos: "'",
  copy: '©',
  gt: '>',
  ldquo: '“',
  lt: '<',
  mdash: '—',
  nbsp: '\u00a0',
  ndash: '–',
  quot: '"',
  rdquo: '”',
  rsquo: '’',
}
const contentBoundaries = JSON.parse(readFileSync(new URL('../../docs/i18n/content-boundaries.json', import.meta.url), 'utf8'))

function filesBelow(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return filesBelow(path)
    return /\.(ts|tsx)$/.test(entry.name) && !entry.name.endsWith('.d.ts') ? [path] : []
  })
}

function decodeJsx(text) {
  return text.replace(/&(#x[\da-f]+|#\d+|\w+);/gi, (match, entity) => {
    if (entity.startsWith('#')) {
      const codePoint = Number(entity.replace(/^#x/i, '0x').replace(/^#/, ''))
      return codePoint <= 0x10ffff ? String.fromCodePoint(codePoint) : match
    }
    return Object.hasOwn(entities, entity) ? entities[entity] : match
  })
}

function jsxText(node) {
  const lines = node.text.split(/\r?\n/)
  return decodeJsx(lines.map((line, index) => {
    if (index > 0) line = line.trimStart()
    if (index < lines.length - 1) line = line.trimEnd()
    return line
  }).filter(line => line.trim()).join(' '))
}

function unwrap(node) {
  while (node && (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node) || ts.isNonNullExpression(node) || ts.isTypeAssertionExpression(node))) {
    node = node.expression
  }
  return node
}

function propertyName(node) {
  if (node && (ts.isIdentifier(node) || ts.isStringLiteralLike(node) || ts.isNumericLiteral(node))) return node.text
  if (node && ts.isComputedPropertyName(node)) return propertyName(unwrap(node.expression))
  return undefined
}

export function createSourceProgram(root = projectRoot) {
  const roots = sourceRoots.flatMap(folder => filesBelow(join(root, folder)))
  const options = { noLib: true, types: [], target: ts.ScriptTarget.ESNext, jsx: ts.JsxEmit.ReactJSX }
  const host = ts.createCompilerHost(options)
  host.resolveModuleNames = (requests, containingFile) => requests.map(request => {
    const base = request.startsWith('@/') ? join(root, request.slice(2))
      : request.startsWith('.') ? resolve(dirname(containingFile), request) : undefined
    if (!base) return undefined
    for (const file of [base, base + '.ts', base + '.tsx', join(base, 'index.ts'), join(base, 'index.tsx')]) {
      if (/\.tsx?$/.test(file) && host.fileExists(file)) return { resolvedFileName: file }
    }
    return undefined
  })
  return ts.createProgram(roots, options, host)
}

function nodePosition(node, root) {
  const source = node.getSourceFile()
  const { line, character } = source.getLineAndCharacterOfPosition(node.getStart(source))
  return { file: relative(root, source.fileName).replace(separator, '/'), line: line + 1, column: character + 1 }
}

function originalImport(node, checker) {
  if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression)) {
    const namespace = checker.getSymbolAtLocation(node.expression)?.declarations?.find(ts.isNamespaceImport)
    if (namespace) return { name: node.name.text, module: namespace.parent.parent.moduleSpecifier.text }
  }
  const specifier = checker.getSymbolAtLocation(node)?.declarations?.find(ts.isImportSpecifier)
  if (!specifier) return undefined
  return { name: (specifier.propertyName ?? specifier.name).text, module: specifier.parent.parent.parent.moduleSpecifier.text }
}

function declaresHook(node, checker) {
  let call = unwrap(node)
  if (call && ts.isAwaitExpression(call)) call = unwrap(call.expression)
  if (!call || !ts.isCallExpression(call)) return false
  const binding = originalImport(call.expression, checker)
  return binding && (
    translatorHooks.has(binding.name) && /(?:^|\/)use-translation$/.test(binding.module)
    || binding.name === 'createTranslator' && /(?:^|\/)translator$/.test(binding.module)
    || binding.name === 'getRequestTranslator' && /(?:^|\/)request-locale$/.test(binding.module)
  )
}

function refValue(node, checker) {
  if (!node || !ts.isPropertyAccessExpression(node) || node.name.text !== 'current') return undefined
  const declaration = checker.getSymbolAtLocation(node.expression)?.valueDeclaration
  const creation = declaration && ts.isVariableDeclaration(declaration) && unwrap(declaration.initializer)
  if (!creation || !ts.isCallExpression(creation)) return undefined
  const origin = originalImport(creation.expression, checker)
  return origin?.module === 'react' && origin.name === 'useRef' ? creation.arguments[0] : undefined
}

function isTranslator(node, checker, seen = new Set()) {
  node = unwrap(node)
  if (!node || seen.has(node)) return false
  seen.add(node)
  const ref = refValue(node, checker)
  if (ref) return isTranslator(ref, checker, seen)
  if (ts.isPropertyAccessExpression(node) && ['t', 'tn'].includes(node.name.text)) {
    if (declaresHook(node.expression, checker)) return node.name.text
    const origin = checker.getSymbolAtLocation(node.expression)?.valueDeclaration
    return !!origin && ts.isVariableDeclaration(origin) && declaresHook(origin.initializer, checker) && node.name.text
  }
  if (!ts.isIdentifier(node)) return false
  const declaration = checker.getSymbolAtLocation(node)?.valueDeclaration
  if (!declaration) return false
  if (ts.isParameter(declaration) || (ts.isBindingElement(declaration) && ts.isParameter(declaration.parent.parent))) {
    const type = checker.getTypeAtLocation(node).aliasSymbol
    if (type?.name === 'UiTranslate' && type.declarations?.some(origin =>
      /(?:^|[\\/])i18n[\\/]translator\.ts$/.test(origin.getSourceFile().fileName),
    )) return 't'
  }
  if (ts.isBindingElement(declaration)) {
    const name = propertyName(declaration.propertyName ?? declaration.name)
    const source = declaration.parent.parent.initializer
    if (['t', 'tn'].includes(name) && declaresHook(source, checker)) return name
    const fromRef = refValue(source, checker)
    if (fromRef && ts.isObjectLiteralExpression(fromRef)) {
      const property = fromRef.properties.find(item => propertyName(item.name) === name)
      if (property && ts.isShorthandPropertyAssignment(property)) {
        const value = checker.getShorthandAssignmentValueSymbol(property)?.valueDeclaration
        const localName = value && (ts.isBindingElement(value) || ts.isVariableDeclaration(value)) ? value.name : undefined
        return isTranslator(localName, checker, seen)
      }
      if (property && ts.isPropertyAssignment(property)) return isTranslator(property.initializer, checker, seen)
    }
  }
  return ts.isVariableDeclaration(declaration) && isTranslator(declaration.initializer, checker, seen)
}

function calledDeclaration(expression, checker) {
  let symbol = checker.getSymbolAtLocation(expression)
  if (symbol?.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol)
  return symbol?.valueDeclaration
}

function functionOwner(node) {
  const parent = node.parent
  if (ts.isVariableDeclaration(parent)) return parent
  if (ts.isCallExpression(parent) && parent.expression.getText() === 'useCallback'
    && ts.isVariableDeclaration(parent.parent)) return parent.parent
  return node
}

function collectInputs(program, checker) {
  const calls = new Map()
  const components = new Map()
  for (const source of program.getSourceFiles()) {
    const visit = node => {
      const call = ts.isCallExpression(node)
      if (call || ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
        const declaration = calledDeclaration(call ? node.expression : node.tagName, checker)
        if (declaration) {
          const collection = call ? calls : components
          const list = collection.get(declaration) ?? []
          list.push(call ? node : node.attributes)
          collection.set(declaration, list)
        }
      }
      ts.forEachChild(node, visit)
    }
    visit(source)
  }
  return { calls, components }
}

function returnValues(declaration) {
  const value = ts.isVariableDeclaration(declaration) ? unwrap(declaration.initializer) : declaration
  if (!value || !ts.isFunctionLike(value)) return []
  const body = value.body
  if (!body) return []
  if (!ts.isBlock(body)) return [body]
  const returns = []
  const visit = node => {
    if (ts.isReturnStatement(node) && node.expression) returns.push(node.expression)
    else if (!ts.isFunctionLike(node)) ts.forEachChild(node, visit)
  }
  visit(body)
  return returns
}

function createResolver(checker, { calls, components }, usedLiterals) {
  const unwrapAlias = symbol => symbol?.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol
  function parameterInputs(parameter) {
    const parent = parameter.parent
    const owner = functionOwner(parent)
    const position = parent.parameters.indexOf(parameter)
    const inputs = (calls.get(owner) ?? []).map(call => call.arguments[position]).filter(Boolean)
    if (position === 0) inputs.push(...(components.get(owner) ?? []))
    if (parameter.initializer) inputs.push(parameter.initializer)
    const invocation = parent.parent
    if (ts.isCallExpression(invocation) && ts.isPropertyAccessExpression(invocation.expression)
      && ['find', 'filter', 'flatMap', 'forEach', 'map', 'some', 'every'].includes(invocation.expression.name.text)) {
      if (parent.parameters[0] === parameter) {
        return { inputs: [invocation.expression.expression], collection: true }
      }
    }
    return { inputs, collection: false }
  }

  function lookup(expression, selectors = [], seen = new Set()) {
    const node = unwrap(expression)
    if (!node || seen.has(node)) return { keys: [], unresolved: true }
    const path = new Set(seen).add(node)
    const next = (value, remaining = selectors) => lookup(value, remaining, path)
    const merge = branches => ({
      keys: branches.flatMap(branch => branch.keys),
      unresolved: branches.length === 0 || branches.some(branch => branch.unresolved),
    })
    if (ts.isStringLiteralLike(node) && selectors.length === 0) {
      usedLiterals.add(node)
      return { keys: [node.text], unresolved: false }
    }
    if (node.kind === ts.SyntaxKind.NullKeyword) return { keys: [], unresolved: false }
    if (ts.isAwaitExpression(node)) return next(node.expression)
    if (ts.isConditionalExpression(node)) return merge([next(node.whenTrue), next(node.whenFalse)])
    if (ts.isBinaryExpression(node)) {
      if ([ts.SyntaxKind.QuestionQuestionToken, ts.SyntaxKind.BarBarToken].includes(node.operatorToken.kind)) {
        return merge([next(node.left), next(node.right)])
      }
      if (node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) return next(node.right)
      if (node.operatorToken.kind === ts.SyntaxKind.PlusToken && selectors.length === 0) {
        const left = next(node.left)
        const right = next(node.right)
        return {
          keys: left.keys.flatMap(a => right.keys.map(b => a + b)),
          unresolved: left.unresolved || right.unresolved,
        }
      }
    }
    // Carry property/index selections backward to the literal map, array, or
    // caller. An unbounded index on a finite map contributes every member.
    if (ts.isPropertyAccessExpression(node)) {
      const result = next(node.expression, [[node.name.text], ...selectors])
      return result.unresolved ? finiteType(node) ?? result : result
    }
    if (ts.isElementAccessExpression(node)) {
      const numericIndex = ts.isNumericLiteral(node.argumentExpression) ? node.argumentExpression.text : undefined
      const index = numericIndex !== undefined ? [numericIndex] : next(node.argumentExpression, []).keys
      return next(node.expression, [index.length ? index : undefined, ...selectors])
    }
    if (selectors.length && ts.isArrayLiteralExpression(node)) {
      if (node.elements.length === 0) return { keys: [], unresolved: false }
      const [index, ...remaining] = selectors
      return merge(node.elements.flatMap((element, offset) => {
        if (ts.isSpreadElement(element)) return [next(element.expression, selectors)]
        if (index && !index.includes(String(offset))) return []
        return [next(element, remaining)]
      }))
    }
    if (selectors.length && ts.isObjectLiteralExpression(node)) {
      const [keys, ...remaining] = selectors
      const entries = node.properties.flatMap(property => {
        if (ts.isSpreadAssignment(property)) return [next(property.expression, selectors)]
        const name = propertyName(property.name)
        if (Array.isArray(keys) && !keys.includes(name)) return []
        if (keys === 'entries' && remaining[0]?.includes('0')) return [{ keys: [name], unresolved: false }]
        const valuePath = keys === 'entries' ? remaining.slice(1) : remaining
        if (ts.isPropertyAssignment(property)) return [next(property.initializer, valuePath)]
        if (ts.isShorthandPropertyAssignment(property)) return [fromSymbol(checker.getShorthandAssignmentValueSymbol(property), valuePath)]
        return []
      })
      return entries.length === 0 && Array.isArray(keys) ? { keys: [], unresolved: false } : merge(entries)
    }
    if (selectors.length && ts.isJsxAttributes(node)) {
      const [keys, ...remaining] = selectors
      const entries = node.properties.flatMap(property => {
        if (ts.isJsxSpreadAttribute(property)) return [next(property.expression, selectors)]
        if (keys && !keys.includes(property.name.getText())) return []
        const initializer = readJsxAttribute(property.initializer)
        if (initializer && ts.isStringLiteral(property.initializer)) {
          usedLiterals.add(initializer)
          return [{ keys: [decodeJsx(initializer.text)], unresolved: false }]
        }
        return [next(initializer, remaining)]
      })
      return entries.length ? merge(entries) : { keys: [], unresolved: false }
    }
    if (ts.isNewExpression(node) && node.expression.getText() === 'Map' && selectors[0] === 'map-values') {
      return next(node.arguments?.[0], [undefined, ['1'], ...selectors.slice(1)])
    }
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
      if (selectors.length && ['filter', 'sort', 'slice', 'toSorted', 'toSpliced'].includes(node.expression.name.text)) return next(node.expression.expression)
      if (node.expression.name.text === 'find') return next(node.expression.expression, [undefined, ...selectors])
      if (node.expression.name.text === 'get') return next(node.expression.expression, ['map-values', ...selectors])
      if (node.expression.expression.getText() === 'Object' && selectors.length) {
        if (node.expression.name.text === 'entries') return next(node.arguments[0], ['entries', ...selectors.slice(1)])
        if (node.expression.name.text === 'values') return next(node.arguments[0], [undefined, ...selectors.slice(1)])
      }
      if (['map', 'flatMap'].includes(node.expression.name.text) && selectors.length > 0) {
        const callback = node.arguments[0]
        if (callback && (ts.isArrowFunction(callback) || ts.isFunctionExpression(callback))) {
          const remaining = node.expression.name.text === 'map' ? selectors.slice(1) : selectors
          return merge(returnValues(callback).map(value => next(value, remaining)))
        }
      }
    }
    if (ts.isCallExpression(node)) {
      const binding = originalImport(node.expression, checker)
      if (binding?.name === 'useMemo' && binding.module === 'react') {
        return merge(returnValues(node.arguments[0]).map(value => next(value)))
      }
      if (binding?.name === 'pickUiError' && /(?:^|\/)ui-error-message$/.test(binding.module)) {
        return merge([next(node.arguments[1], [undefined]), next(node.arguments[2])])
      }
      const declaration = calledDeclaration(node.expression, checker)
      if (declaration) return merge(returnValues(declaration).map(value => next(value)))
      return finiteType(node) ?? { keys: [], unresolved: true }
    }
    if (ts.isIdentifier(node)) {
      if (node.text === 'undefined') return { keys: [], unresolved: false }
      const result = fromSymbol(checker.getSymbolAtLocation(node), selectors)
      if (!result.unresolved) return result
      return finiteType(node) ?? result
    }
    return { keys: [], unresolved: true }

    function finiteType(expression) {
      if (selectors.length) return undefined
      const type = checker.getTypeAtLocation(expression)
      const members = type.isUnion() ? type.types : [type]
      if (members.every(member => member.isStringLiteral() || (member.flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined)))) {
        return { keys: members.filter(member => member.isStringLiteral()).map(member => member.value), unresolved: false }
      }
      return undefined
    }

    function fromSymbol(symbol, remaining) {
      const declaration = unwrapAlias(symbol)?.valueDeclaration
      if (!declaration) return { keys: [], unresolved: true }
      if (ts.isVariableDeclaration(declaration)) return next(declaration.initializer, remaining)
      if (ts.isParameter(declaration)) {
        const { inputs, collection } = parameterInputs(declaration)
        return merge(inputs.map(input => next(input, collection ? [undefined, ...remaining] : remaining)))
      }
      if (ts.isBindingElement(declaration)) {
        const binding = declaration.parent
        const target = binding.parent
        const key = ts.isArrayBindingPattern(binding) ? String(binding.elements.indexOf(declaration)) : propertyName(declaration.propertyName ?? declaration.name)
        const properties = [[key], ...remaining]
        if (ts.isParameter(target)) {
          const { inputs, collection } = parameterInputs(target)
          const options = inputs.map(input => next(input, collection ? [undefined, ...properties] : properties))
          if (declaration.initializer) options.push(next(declaration.initializer, remaining))
          return merge(options)
        }
        const initializer = unwrap(target.initializer)
        const state = initializer && ts.isCallExpression(initializer) && originalImport(initializer.expression, checker)?.name === 'useState'
        const stateSetter = state && binding.elements[1]
        if (ts.isArrayBindingPattern(binding) && declaration === binding.elements[0] && stateSetter) {
          const inputs = [initializer.arguments[0], ...(calls.get(stateSetter) ?? []).map(call => call.arguments[0])].filter(Boolean)
          return merge(inputs.map(input => next(input, remaining)))
        }
        return next(target.initializer, properties)
      }
      if (ts.isPropertyAssignment(declaration)) return next(declaration.initializer, remaining)
      return { keys: [], unresolved: true }
    }
  }

  return lookup
}

function looksLikeCopy(value) {
  return /\p{L}/u.test(value) && !/^(?:https?:|[./#]|[a-z]+(?:-[a-z\d]+){2,}$)/i.test(value)
}

function keysOfValues(node) {
  node = unwrap(node)
  if (node && ts.isArrowFunction(node) && !ts.isBlock(node.body)) node = unwrap(node.body)
  if (!node || !ts.isObjectLiteralExpression(node) || node.properties.some(ts.isSpreadAssignment)) return undefined
  return node.properties.map(property => propertyName(property.name)).filter(Boolean)
}

function elementAttribute(node, name) {
  return node.attributes.properties.find(property => ts.isJsxAttribute(property) && property.name.getText() === name)?.initializer
}

function readJsxAttribute(initializer) {
  if (!initializer) return undefined
  return ts.isJsxExpression(initializer) ? initializer.expression : initializer
}

function isRuntimeTranslate(text) {
  return /^(?:https?:\/\/[^/]+)?\/api\/translate(?:[/?#]|$)/.test(text)
}

function notificationKind(node, checker) {
  const callee = node.expression
  if (ts.isPropertyAccessExpression(callee)) {
    const binding = originalImport(callee.expression, checker)
    if (binding?.module === 'sonner' && binding.name === 'toast'
      && ['error', 'success', 'warning', 'info', 'message', 'loading'].includes(callee.name.text)) {
      return 'toast.' + callee.name.text
    }
    if (['window', 'globalThis', 'self'].includes(callee.expression.getText()) && ['alert', 'confirm', 'prompt'].includes(callee.name.text)) {
      return callee.name.text
    }
  }
  const binding = originalImport(callee, checker)
  if (binding?.module === 'sonner' && binding.name === 'toast') return 'toast'
  if (ts.isIdentifier(callee) && ['alert', 'confirm', 'prompt'].includes(callee.text)
    && !checker.getSymbolAtLocation(callee)?.valueDeclaration) return callee.text
  return undefined
}

function notificationMessages(node, checker) {
  const kind = notificationKind(node, checker)
  if (!kind) return []
  const message = node.arguments[0]
  const fields = message ? [{ kind, message }] : []
  if (!kind.startsWith('toast')) return fields
  const options = (expression, parent = kind) => {
    const value = unwrap(expression)
    if (!value) return
    if (ts.isConditionalExpression(value)) {
      options(value.whenTrue, parent)
      options(value.whenFalse, parent)
      return
    }
    if (!ts.isObjectLiteralExpression(value)) return
    for (const property of value.properties) {
      if (ts.isSpreadAssignment(property)) {
        options(property.expression, parent)
        continue
      }
      if (!ts.isPropertyAssignment(property)) continue
      const name = propertyName(property.name)
      if (name === 'description' && parent === kind) fields.push({ kind: parent + '.description', message: property.initializer })
      if (name === 'label' && parent !== kind) fields.push({ kind: parent, message: property.initializer })
      if (['action', 'cancel'].includes(name)) options(property.initializer, parent + '.' + name)
    }
  }
  options(node.arguments[1])
  return fields
}

function isNoticeTranslation(expression, checker) {
  const binding = originalImport(expression, checker)
  return binding?.name === 'localizedNotice' && /(?:^|\/)localized-notice$/.test(binding.module)
}

function noticeTranslations(expression, checker, { calls }, path = new Set(), indirect = false, chained = false) {
  const node = unwrap(expression)
  if (!node || path.has(node)) return []
  const seen = new Set(path).add(node)
  const recurse = (child, viaBinding = indirect, hasChain = chained) =>
    noticeTranslations(child, checker, { calls }, seen, viaBinding, hasChain)

  if (ts.isCallExpression(node)) {
    if (isNoticeTranslation(node.expression, checker)) return []
    if (isTranslator(node.expression, checker) === 't') return [{ node, indirect, chained }]
    if (ts.isPropertyAccessExpression(node.expression)
      && ['replace', 'replaceAll', 'trim'].includes(node.expression.name.text)) {
      return recurse(node.expression.expression, indirect, true)
    }
  }
  if (ts.isConditionalExpression(node)) return [...recurse(node.whenTrue), ...recurse(node.whenFalse)]
  if (ts.isBinaryExpression(node)) {
    const operator = node.operatorToken.kind
    if (operator === ts.SyntaxKind.AmpersandAmpersandToken) return recurse(node.right)
    if ([ts.SyntaxKind.QuestionQuestionToken, ts.SyntaxKind.BarBarToken].includes(operator)) {
      return [...recurse(node.left), ...recurse(node.right)]
    }
  }
  if (!ts.isIdentifier(node)) return []
  const declaration = checker.getSymbolAtLocation(node)?.valueDeclaration
  if (!declaration) return []
  if (ts.isVariableDeclaration(declaration)) return recurse(declaration.initializer, true)

  if (ts.isParameter(declaration)) {
    const param = declaration.parent.parameters.indexOf(declaration)
    return (calls.get(functionOwner(declaration.parent)) ?? []).flatMap(call => recurse(call.arguments[param], true))
  }
  if (ts.isBindingElement(declaration) && ts.isParameter(declaration.parent.parent)) {
    const parameter = declaration.parent.parent
    const param = parameter.parent.parameters.indexOf(parameter)
    const key = propertyName(declaration.propertyName ?? declaration.name)
    return (calls.get(functionOwner(parameter.parent)) ?? []).flatMap(call => {
      const input = unwrap(call.arguments[param])
      if (!input || !ts.isObjectLiteralExpression(input)) return []
      const property = input.properties.find(item => propertyName(item.name) === key)
      return property && ts.isPropertyAssignment(property) ? recurse(property.initializer, true) : []
    })
  }
  return []
}

function isLocalized(node, checker, { calls }, visited = new Set()) {
  node = unwrap(node)
  if (!node || visited.has(node)) return false
  const seen = new Set(visited).add(node)
  const check = child => isLocalized(child, checker, { calls }, seen)
  if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node) || ts.isJsxFragment(node)) return true
  if (ts.isCallExpression(node)) {
    const binding = originalImport(node.expression, checker)
    if (isTranslator(node.expression, checker)) return true
    if (isNoticeTranslation(node.expression, checker)) return true
    if (['translateText', 'shareText', 'skippedPhotosLine'].includes(binding?.name)
      && /(?:translator|share-translations|skipped-photos-line)$/.test(binding.module)) return true
    if (ts.isPropertyAccessExpression(node.expression) && ['replace', 'replaceAll', 'trim'].includes(node.expression.name.text)) {
      return check(node.expression.expression)
    }
  }
  if (ts.isConditionalExpression(node)) return check(node.whenTrue) && check(node.whenFalse)
  if (ts.isPropertyAccessExpression(node) && ['title', 'description', 'cta'].includes(node.name.text)) {
    const declaration = checker.getSymbolAtLocation(node.expression)?.valueDeclaration
    const copy = declaration && ts.isVariableDeclaration(declaration) ? declaration.initializer : undefined
    if (copy && ts.isCallExpression(copy) && copy.expression.getText() === 'billingBlockNoticeCopy') {
      return /(?:^|[\\/])billing[\\/]block-toast\.ts$/.test(calledDeclaration(copy.expression, checker)?.getSourceFile().fileName ?? '')
    }
  }
  if (ts.isIdentifier(node)) {
    const declaration = checker.getSymbolAtLocation(node)?.valueDeclaration
    if (declaration && ts.isVariableDeclaration(declaration)) return check(declaration.initializer)
    if (declaration && ts.isParameter(declaration)) {
      const parent = declaration.parent
      const owner = functionOwner(parent)
      const invocations = calls.get(owner)
      const index = parent.parameters.indexOf(declaration)
      return !!invocations?.length && invocations.every(call => check(call.arguments[index]))
    }
    if (declaration && ts.isBindingElement(declaration) && ts.isParameter(declaration.parent.parent)) {
      const parameter = declaration.parent.parent
      const invocations = calls.get(functionOwner(parameter.parent))
      const index = parameter.parent.parameters.indexOf(parameter)
      const key = propertyName(declaration.propertyName ?? declaration.name)
      return !!invocations?.length && invocations.every(call => {
        const input = unwrap(call.arguments[index])
        if (!input || !ts.isObjectLiteralExpression(input)) return false
        const property = input.properties.find(item => propertyName(item.name) === key)
        return !!property && ts.isPropertyAssignment(property) && check(property.initializer)
      })
    }
  }
  return false
}

function isErrorDisplay(expression) {
  const node = unwrap(expression)
  if (!node) return false
  if (ts.isIdentifier(node)) {
    return /^(?:error(?:Message)?|formError|\w+Error(?:Message)?)$/.test(node.text)
  }
  if (ts.isPropertyAccessExpression(node)) {
    if (/^(?:error|errorMessage|formError)$/.test(node.name.text)) return true
    return node.name.text === 'message' && /(?:\berrors?\b|Error\b)/.test(node.expression.getText())
  }
  return false
}

function rawBranches(expression, includeTemplates = false) {
  const node = unwrap(expression)
  if (!node) return []
  if (ts.isStringLiteralLike(node)) return [node]
  if (includeTemplates && ts.isTemplateExpression(node)) {
    const fixedText = node.head.text + node.templateSpans.map(span => span.literal.text).join('')
    return /\p{L}/u.test(fixedText) ? [node] : []
  }
  if (ts.isConditionalExpression(node)) return [
    ...rawBranches(node.whenTrue, includeTemplates),
    ...rawBranches(node.whenFalse, includeTemplates),
  ]
  if (ts.isBinaryExpression(node)) {
    const operator = node.operatorToken.kind
    if (operator === ts.SyntaxKind.AmpersandAmpersandToken) return rawBranches(node.right, includeTemplates)
    if (operator === ts.SyntaxKind.QuestionQuestionToken || operator === ts.SyntaxKind.BarBarToken) {
      return [...rawBranches(node.left, includeTemplates), ...rawBranches(node.right, includeTemplates)]
    }
  }
  return []
}

function classifyRaw(value, file) {
  for (const boundary of contentBoundaries.raw) {
    const surface = boundary.files.some(path => path.endsWith('/') ? file.startsWith(path) : file === path)
    if (surface && (!boundary.values || boundary.values.includes(value))) return boundary.classification
  }
  if (/^(?:Xtimator(?: AI| Team)?|Xtimate|WhatsApp|Skale(?: Club)?|Stripe|Google|Gmail|Apple|Firebase|Deepgram|Meta|TikTok|Twitter|Instagram|Facebook|Inngest|OpenRouter|OpenAI|Microsoft|Supabase|Cloudflare|Coolify|GitHub|Resend|Twilio|Android|iOS|Chrome|Safari|App Store|Google Play)$/i.test(value)) return 'brand'
  if (/^(?:[A-Z]{2,}|English|Português|Español|[A-Z]+\d+|\d+x\d+|[a-z]+(?:_[A-Za-z\d]+)+|\{[a-z_]+\}|getUpdates|claude|p90|MG…|0123456789abcdef0123456789abcdef)$/.test(value)) return 'identifier'
  if (/^(?:[\w.+-]+@[\w.-]+\.[a-z]{2,}|(?:www\.)?example\.com|\(555\) 000-0000|#(?:[0-9a-f]{3}){1,2})$/i.test(value)) return 'sample-data'
  return 'product-copy'
}

export function buildInventory(root = projectRoot) {
  const program = createSourceProgram(root)
  const checker = program.getTypeChecker()
  const usedLiterals = new WeakSet()
  const inputs = collectInputs(program, checker)
  const lookup = createResolver(checker, inputs, usedLiterals)
  const uses = []
  const dynamic = []
  const raw = []
  const runtimeTranslate = []
  const notifications = []
  const staleNotices = new Map()
  const errors = []
  const addUse = (node, expression, values, kind, literal, plural = false) => {
    const position = nodePosition(node, root)
    const result = literal !== undefined ? { keys: [literal], unresolved: false } : lookup(expression)
    const explicitKeys = keysOfValues(values)
    const valueKeys = plural && (!values || explicitKeys) ? ['count', ...(explicitKeys ?? [])] : explicitKeys
    const directlyRendered = kind === 'T' || kind === 'notice' || ts.isJsxExpression(node.parent)
    const directLiteral = expression && ts.isStringLiteralLike(unwrap(expression))
    for (const key of new Set(result.keys.filter(key => key || directLiteral))) {
      uses.push({ ...position, key, kind, directlyRendered, ...(values || plural ? { hasValues: true, valueKeys } : {}) })
    }
    if (result.unresolved) dynamic.push({ ...position, expression: expression?.getText() ?? node.getText(), kind })
  }
  const addRaw = (node, value, kind) => {
    if (!looksLikeCopy(value)) return
    const position = nodePosition(node, root)
    raw.push({ node, ...position, value, kind, classification: classifyRaw(value, position.file) })
  }
  for (const source of program.getSourceFiles()) {
    if (source.fileName.endsWith('.d.ts')) continue
    const sourcePath = relative(root, source.fileName).replace(separator, '/')
    if (sourcePath.startsWith('../') || !sourceRoots.some(directory => sourcePath.startsWith(directory + '/'))) continue
    const visit = (node, translatedParent = false) => {
      if (ts.isCallExpression(node)) {
        const binding = originalImport(node.expression, checker)
        const translator = isTranslator(node.expression, checker)
        if (isNoticeTranslation(node.expression, checker) && sourcePath !== 'lib/i18n/localized-notice.tsx') {
          addUse(node, node.arguments[1], node.arguments[2], 'notice')
        }
        else if (translator === 't' && !['components/i18n/t.tsx', 'lib/i18n/localized-notice.tsx'].includes(sourcePath)) {
          addUse(node, node.arguments[0], node.arguments[1], 'hook')
        }
        else if (translator === 'tn') {
          addUse(node, node.arguments[0], node.arguments[3], 'plural', undefined, true)
          addUse(node, node.arguments[1], node.arguments[3], 'plural', undefined, true)
        }
        else if (binding?.name === 'translateText' && /(?:^|\/)translator$/.test(binding.module)) {
          const source = node.arguments[0]
          const validationLookup = sourcePath === 'lib/i18n/validation-message.ts' && source?.getText() === 'message'
          if (!validationLookup && !['components/i18n/t.tsx', 'lib/i18n/localized-notice.tsx'].includes(sourcePath)) addUse(node, source, node.arguments[2], 'direct')
        }
        else if (binding?.name === 'shareText' && /(?:^|\/)share-translations$/.test(binding.module)) {
          addUse(node, node.arguments[1], node.arguments[2], 'share')
        }
        if (['fetch', 'window.fetch', 'globalThis.fetch'].includes(node.expression.getText())) {
          const { keys } = lookup(node.arguments[0])
          if (keys.some(isRuntimeTranslate)) {
            runtimeTranslate.push(nodePosition(node, root))
          }
        }
        for (const { kind, message } of notificationMessages(node, checker)) {
          if (kind.startsWith('toast')) {
            for (const call of noticeTranslations(message, checker, inputs)) {
              const position = nodePosition(call.node, root)
              staleNotices.set(call.node, {
                ...position,
                kind,
                expression: call.node.getText(),
                translator: call.node.expression.getText(),
                offset: call.node.getStart(),
                end: call.node.getEnd(),
                ...{ indirect: call.indirect, chained: call.chained },
              })
            }
          }
          if (isLocalized(message, checker, inputs)) continue
          const position = nodePosition(message, root)
          const result = lookup(message)
          notifications.push({
            ...position,
            kind,
            expression: message.getText(),
            classification: classifyRaw(message.getText(), position.file),
            keys: [...new Set(result.keys.filter(Boolean))],
            unresolved: result.unresolved,
          })
        }
      }
      if (ts.isStringLiteralLike(node) && isRuntimeTranslate(node.text)) {
        runtimeTranslate.push(nodePosition(node, root))
      }
      let translated = false
      if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) {
        const opening = ts.isJsxElement(node) ? node.openingElement : node
        const binding = originalImport(opening.tagName, checker)
        translated = binding?.name === 'T' && (/(?:^|\/)i18n\/t$/.test(binding.module)
          || /(?:^|[\\/])components[\\/]i18n[\\/]t\.tsx$/.test(calledDeclaration(opening.tagName, checker)?.getSourceFile().fileName ?? ''))
        if (translated) {
          const source = elementAttribute(opening, 'text')
          const values = readJsxAttribute(elementAttribute(opening, 'values'))
          if (source) addUse(node, readJsxAttribute(source), values, 'T', ts.isStringLiteral(source) ? decodeJsx(source.text) : undefined)
          else if (ts.isJsxElement(node)) {
            const children = node.children.filter(child => !ts.isJsxText(child) || jsxText(child).trim())
            if (children.length === 1 && ts.isJsxText(children[0])) addUse(node, undefined, values, 'T', jsxText(children[0]))
            else if (children.length === 1 && ts.isJsxExpression(children[0])) addUse(node, children[0].expression, values, 'T')
            else addUse(node, undefined, values, 'T')
          }
        }
      }
      if (/^(?:app\/(?!api\/)|components\/)/.test(sourcePath) && !translatedParent && !translated) {
        const tagName = node.parent && ts.isJsxElement(node.parent) ? node.parent.openingElement.tagName.getText() : undefined
        const embeddedCode = tagName === 'script' || tagName === 'style' || tagName === 'code' || tagName === 'kbd'
        if (ts.isJsxText(node) && !embeddedCode) addRaw(node, jsxText(node).trim(), 'text')
        if (ts.isJsxAttribute(node) && copyAttributes.has(node.name.getText())) {
          for (const value of rawBranches(readJsxAttribute(node.initializer), true)) {
            const text = ts.isTemplateExpression(value) ? value.getText()
              : ts.isStringLiteral(node.initializer) ? decodeJsx(value.text) : value.text
            addRaw(value, text, node.name.getText())
          }
        }
        if (ts.isJsxExpression(node) && (ts.isJsxElement(node.parent) || ts.isJsxFragment(node.parent)) && !embeddedCode) {
          for (const value of rawBranches(node.expression)) addRaw(value, value.text.trim(), 'text')
          if (isErrorDisplay(node.expression) && !isLocalized(node.expression, checker, inputs)) {
            const position = nodePosition(node.expression, root)
            const expression = node.expression.getText()
            errors.push({ ...position, expression, classification: classifyRaw(expression, position.file) })
          }
        }
      }
      ts.forEachChild(node, child => visit(child, translatedParent || translated))
    }
    visit(source)
  }
  return {
    uses,
    dynamic,
    raw: raw.filter(entry => !usedLiterals.has(entry.node)).map(entry =>
      Object.fromEntries(Object.entries(entry).filter(([key]) => key !== 'node'))),
    runtimeTranslate,
    notifications,
    staleNotices: [...staleNotices.values()],
    errors,
    program,
  }
}
