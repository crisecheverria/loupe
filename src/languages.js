// What each metric looks for in a language's tree-sitter syntax tree.
//   functions  outermost ones are measured; functions inside them count towards their parent
//   branches   each adds a path (cyclomatic complexity); nesting: each adds a level of depth
//   arms       cases of a switch or match: a path each, but no level; `fallback` ones are free
//   gaps       valid code the grammar can't read, blanked out so the rest still parses
//   imports    left out when looking for duplicates
//   chained    `else if` written as its own node
//   logical    operators that add a path; conditionOnly ones count only in a condition's size
const LANGUAGES = [
  {
    extensions: ['.rs'],
    gaps: [/&raw\b(?!\s+(?:const|mut)\b)/g, /\bunsafe(?=\s+extern\b)/g],
    imports: ['use_declaration'],
    wasm: 'tree-sitter-rust/tree-sitter-rust.wasm',
    functions: ['function_item'],
    closures: ['closure_expression'],
    branches: ['if_expression', 'while_expression', 'for_expression'],
    nesting: ['if_expression', 'while_expression', 'for_expression', 'loop_expression', 'match_expression'],
    arms: ['match_arm'],
    fallback: /^_\s*=>/,
    logical: ['&&', '||'],
    parameters: ['parameter', 'variadic_parameter'],
  },
  {
    extensions: ['.py'],
    imports: ['import_statement', 'import_from_statement', 'future_import_statement'],
    wasm: 'tree-sitter-python/tree-sitter-python.wasm',
    functions: ['function_definition'],
    closures: ['lambda'],
    branches: ['if_statement', 'while_statement', 'for_statement', 'except_clause', 'conditional_expression', 'if_clause'],
    nesting: ['if_statement', 'while_statement', 'for_statement', 'except_clause', 'match_statement'],
    arms: ['case_clause'],
    fallback: /^case\s+_\s*:/,
    chained: ['elif_clause'],
    logical: ['and', 'or'],
    parameters: ['identifier', 'typed_parameter', 'default_parameter', 'typed_default_parameter', 'list_splat_pattern', 'dictionary_splat_pattern'],
    receiver: /^(self|cls)\b/,
  },
  {
    extensions: ['.go'],
    imports: ['import_declaration', 'package_clause'],
    wasm: 'tree-sitter-go/tree-sitter-go.wasm',
    functions: ['function_declaration', 'method_declaration'],
    closures: ['func_literal'],
    branches: ['if_statement', 'for_statement'],
    nesting: ['if_statement', 'for_statement', 'expression_switch_statement', 'type_switch_statement', 'select_statement'],
    arms: ['expression_case', 'type_case', 'communication_case'],
    logical: ['&&', '||'],
    parameters: ['parameter_declaration', 'variadic_parameter_declaration'],
  },
  {
    extensions: ['.java'],
    imports: ['import_declaration', 'package_declaration'],
    wasm: 'tree-sitter-java/tree-sitter-java.wasm',
    functions: ['method_declaration', 'constructor_declaration', 'compact_constructor_declaration'],
    closures: ['lambda_expression'],
    branches: ['if_statement', 'while_statement', 'do_statement', 'for_statement', 'enhanced_for_statement', 'catch_clause', 'ternary_expression'],
    nesting: ['if_statement', 'while_statement', 'do_statement', 'for_statement', 'enhanced_for_statement', 'catch_clause', 'switch_expression'],
    arms: ['switch_label'],
    fallback: /^default\b/,
    logical: ['&&', '||'],
    parameters: ['formal_parameter', 'spread_parameter'],
  },
  {
    extensions: ['.lua'],
    wasm: '@tree-sitter-grammars/tree-sitter-lua/tree-sitter-lua.wasm',
    functions: ['function_declaration', 'function_definition'],
    closures: [],
    branches: ['if_statement', 'while_statement', 'for_statement', 'repeat_statement'],
    nesting: ['if_statement', 'while_statement', 'for_statement', 'repeat_statement'],
    arms: [],
    chained: ['elseif_statement'],
    // `x or default` is Lua's `??`, which isn't counted in JavaScript either.
    logical: ['and'],
    conditionOnly: ['or'],
    parameters: ['identifier', 'vararg_expression'],
  },
];

export const languageOf = (filePath) => LANGUAGES.find((language) => language.extensions.some((ext) => filePath.endsWith(ext)));

// Files of one family can import and duplicate each other; JavaScript and TypeScript are one.
export const familyOf = (filePath) => languageOf(filePath)?.extensions[0] ?? 'script';
