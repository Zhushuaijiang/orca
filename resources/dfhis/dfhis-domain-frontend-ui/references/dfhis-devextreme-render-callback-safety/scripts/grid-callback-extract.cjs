const fs = require('fs')
const path = require('path')
const parser = require(require.resolve('@babel/parser', {paths: [process.cwd()]}))
const compiler = require(require.resolve('vue-template-compiler', {paths: [process.cwd()]}))
const [input, output] = process.argv.slice(2)
if (!input || !output) throw new Error('Usage: node grid-callback-extract.cjs inventory.json callbacks.json')
const inventory = JSON.parse(fs.readFileSync(input, 'utf8'))
const limitations = [
  'Candidates are not confirmed defects; verify binding, argument contract, reachability and exception propagation.',
  'Vue template inline expressions and aliases imported from other files require manual review.',
  'Nested destructuring, local aliases and nested shadowed variables are not resolved; simple value/data parameter destructuring is recognized.',
  'Guard, try/catch and full data-flow analysis are not performed.',
  'Only files selected by the inventory are parsed; this is not a complete application correctness audit.'
]
const callbacks = [], errors = []
const known = /customizeText|calculate(?:Cell|Display|Group|Sort)Value|calculateCustomSummary|cellTemplate|headerCellTemplate|(?:on)?CellPrepared|(?:on)?RowPrepared|(?:on)?ContentReady|customizeColumns/i
const methods = new Set(['toDecimalScalePlaces','toFixed','toPrecision','toUpperCase','toLowerCase','trim','substring','substr','split','replace','map','filter','forEach','reduce'])
function boundPropertyNames(parameter, property) {
  if (parameter?.type === 'AssignmentPattern') parameter = parameter.left
  if (parameter?.type !== 'ObjectPattern') return new Set()
  return new Set(parameter.properties.flatMap(entry => {
    if ((entry.key?.name || entry.key?.value) !== property) return []
    const target = entry.value?.type === 'AssignmentPattern' ? entry.value.left : entry.value
    return target?.type === 'Identifier' ? [target.name] : []
  }))
}
function visit(node, callback, parent = null) {
  if (!node || typeof node !== 'object') return
  if (node.type) callback(node, parent)
  for (const [key, value] of Object.entries(node)) {
    if (['loc','start','end','comments','tokens'].includes(key)) continue
    if (Array.isArray(value)) value.forEach(child=>visit(child,callback,node))
    else if (value && typeof value === 'object') visit(value,callback,node)
  }
}
for (const file of inventory.files) {
  const raw = fs.readFileSync(path.join(file.repository,file.file),'utf8')
  let source = raw, offset = 0, lang = ''
  const aliases = new Map()
  for (const binding of raw.matchAll(/(?:[:@])?(customize-text|calculate-cell-value|calculate-display-value|calculate-custom-summary|cell-prepared|row-prepared|content-ready|customize-columns)\s*=\s*["']\s*([A-Za-z_$][\w$]*)\s*["']/g)) aliases.set(binding[2],binding[1])
  if (file.file.endsWith('.vue')) {
    const block = compiler.parseComponent(raw).script
    if (!block) continue
    source=block.content; offset=raw.slice(0,block.start).split('\n').length-1; lang=block.lang||''
  }
  let ast
  try {
    ast=parser.parse(source,{sourceType:'unambiguous',allowReturnOutsideFunction:true,errorRecovery:true,plugins:['jsx',...(lang==='ts'||/\.tsx?$/.test(file.file)?['typescript']:[]),'decorators-legacy']})
    for (const error of ast.errors || []) errors.push({repo:file.repo,file:file.file,message:error.message,recovered:true})
  }
  catch(error){errors.push({repo:file.repo,file:file.file,message:error.message,recovered:false});continue}
  visit(ast,(node,parent)=>{
    if(!['ObjectMethod','ClassMethod','FunctionDeclaration','FunctionExpression','ArrowFunctionExpression'].includes(node.type))return
    const name=node.key?.name||node.key?.value||node.id?.name||parent?.key?.name||parent?.key?.value||(parent?.type==='VariableDeclarator'?parent.id?.name:null)||(parent?.type==='AssignmentExpression'?(parent.left?.property?.name||parent.left?.property?.value):null)||''
    if(!known.test(String(name))&&!aliases.has(name))return
    const param=node.params?.[0]?.name
    const valueNames=boundPropertyNames(node.params?.[0],'value')
    const dataNames=boundPropertyNames(node.params?.[0],'data')
    const body=source.slice(node.start,node.end)
    const directPrimitiveCalls=[],valuePrimitiveCalls=[],eventDataReads=[],unprotectedParsers=[]
    visit(node.body,(child)=>{
      if(['CallExpression','OptionalCallExpression'].includes(child.type)) {
        const callee=child.callee
        if(['MemberExpression','OptionalMemberExpression'].includes(callee?.type)&&methods.has(callee.property?.name)){
          const call={line:offset+(child.loc?.start.line||0),method:callee.property.name,text:source.slice(child.start,child.end).slice(0,200)}
          if(param&&callee.object?.type==='Identifier'&&callee.object.name===param)directPrimitiveCalls.push(call)
          else if((param&&['MemberExpression','OptionalMemberExpression'].includes(callee.object?.type)&&callee.object.object?.name===param&&callee.object.property?.name==='value')||(callee.object?.type==='Identifier'&&valueNames.has(callee.object.name)))valuePrimitiveCalls.push(call)
        }
        if(callee?.name==='decodeURIComponent'||(callee?.object?.name==='JSON'&&callee?.property?.name==='parse'))unprotectedParsers.push({line:offset+(child.loc?.start.line||0),text:source.slice(child.start,child.end).slice(0,200)})
      }
      if(['MemberExpression','OptionalMemberExpression'].includes(child.type)&&((param&&child.object?.object?.name===param&&child.object?.property?.name==='data')||(child.object?.type==='Identifier'&&dataNames.has(child.object.name))))eventDataReads.push({line:offset+(child.loc?.start.line||0),text:source.slice(child.start,child.end).slice(0,150)})
    })
    callbacks.push({repo:file.repo,repository:file.repository,file:file.file,line:offset+(node.loc?.start.line||0),name,binding:aliases.get(name)||null,param:source.slice(node.params?.[0]?.start||0,node.params?.[0]?.end||0),directPrimitiveCalls,valuePrimitiveCalls,eventDataReads,unprotectedParsers,body:body.slice(0,5000),bodyTruncated:body.length>5000})
  })
}
const result={schemaVersion:1,capturedAt:new Date().toISOString(),scope:inventory.scope,limitations,callbacks,parseErrors:errors,totals:{callbackFunctions:callbacks.length,directPrimitiveCandidates:callbacks.filter(c=>c.directPrimitiveCalls.length).length,valuePrimitiveCandidates:callbacks.filter(c=>c.valuePrimitiveCalls.length).length,eventDataReadCandidates:callbacks.filter(c=>c.eventDataReads.length).length,parserCandidates:callbacks.filter(c=>c.unprotectedParsers.length).length,parseErrors:errors.length,unparsedFiles:errors.filter(error=>!error.recovered).length}}
fs.writeFileSync(output,JSON.stringify(result,null,2)+'\n')
console.log(JSON.stringify(result.totals,null,2))
console.log(JSON.stringify({candidatePreview:callbacks.filter(c=>c.directPrimitiveCalls.length).slice(0,20).map(({repo,file,line,name,directPrimitiveCalls})=>({repo,file,line,name,directPrimitiveCalls})),report:output},null,2))
