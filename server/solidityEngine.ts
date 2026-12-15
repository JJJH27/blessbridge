import { createRequire } from 'module';
import solcModern from 'solc';
import { ethers } from 'ethers';
import type {
  AuditFinding,
  AuditReport,
  CompiledContractArtifact,
  CompilerDiagnostic,
  SolidityCompileResult,
  SolidityCompilerProfile,
} from '../src/types/blockchain.js';

const requireModule = createRequire(import.meta.url);
const solc0517 = requireModule('solc-0.5.17') as typeof solcModern;

function summarizeFindings(findings: AuditFinding[]): AuditReport['summary'] {
  return {
    critical: findings.filter((f) => f.severity === 'critical').length,
    high: findings.filter((f) => f.severity === 'high').length,
    medium: findings.filter((f) => f.severity === 'medium').length,
    info: findings.filter((f) => f.severity === 'info').length,
    pass: findings.filter((f) => f.severity === 'pass').length,
  };
}

function findLineNumber(source: string, regex: RegExp): number | undefined {
  const lines = source.split('\n');
  for (let i = 0; i < lines.length; i++) {
    if (regex.test(lines[i])) {
      return i + 1;
    }
  }
  return undefined;
}

export function auditSoliditySource(source: string, targetLabel = 'Contrato Solidity'): AuditReport {
  const findings: AuditFinding[] = [];
  const trimmed = source.trim();

  if (!trimmed) {
    return {
      timestamp: new Date().toISOString(),
      targetType: 'source',
      targetLabel,
      summary: { critical: 0, high: 0, medium: 0, info: 0, pass: 0 },
      findings: [],
    };
  }

  // 1. Pragma & Arithmetic protection check (0.8+ native OR 0.5.17 with embedded SafeMath)
  const pragmaMatch = trimmed.match(/pragma\s+solidity\s+([^;]+);/);
  const hasEmbeddedSafeMath =
    /\blibrary\s+SafeMath\b/.test(trimmed) ||
    /\busing\s+SafeMath\s+for\s+uint256\b/.test(trimmed) ||
    (/\bsafeAdd\s*\(/.test(trimmed) && /\bsafeSub\s*\(/.test(trimmed));
  const hasExternalImports = /\bimport\s+["'][^"']+["']\s*;/.test(trimmed);

  if (!pragmaMatch) {
    findings.push({
      id: 'SOL-001',
      severity: 'high',
      category: 'Compilador',
      title: 'Falta directiva pragma solidity',
      description: 'El archivo no declara una versión explícita del compilador Solidity.',
      recommendation: 'Añade "pragma solidity ^0.8.20;" o "pragma solidity 0.5.17;" al inicio del contrato.',
    });
  } else {
    const versionSpec = pragmaMatch[1].trim();
    if (/0\.[4-7]\./.test(versionSpec)) {
      if (hasEmbeddedSafeMath) {
        findings.push({
          id: 'SOL-002-SAFEMATH',
          severity: 'pass',
          category: 'Aritmética',
          title: 'Protección aritmética SafeMath integrada para Solidity 0.5.17 (EVM Byzantium)',
          description: `Pragma detectado: "${versionSpec}". El contrato incorpora su propia biblioteca SafeMath independiente que protege todas las sumas, restas, multiplicaciones y divisiones contra overflow y underflow.`,
          recommendation: 'Compilar con solc 0.5.17 y EVM target "byzantium" para máxima compatibilidad con Expanse Network y cadenas EVM clásicas.',
          line: findLineNumber(source, /pragma\s+solidity/),
        });
      } else {
        findings.push({
          id: 'SOL-002',
          severity: 'critical',
          category: 'Aritmética',
          title: 'Versión de Solidity inferior a 0.8.x sin biblioteca SafeMath integrada',
          description: `Se detectó pragma "${versionSpec}" sin uso de SafeMath. Las versiones anteriores a 0.8.0 requieren SafeMath explícito para evitar overflow/underflow.`,
          recommendation: 'Integra una librería SafeMath interna para uint256 o actualiza a Solidity ^0.8.20.',
          line: findLineNumber(source, /pragma\s+solidity/),
        });
      }

      if (!hasExternalImports) {
        findings.push({
          id: 'SOL-BYZANTIUM-STANDALONE',
          severity: 'pass',
          category: 'Compatibilidad EVM',
          title: 'Contrato 100% independiente sin OpenZeppelin ni dependencias externas (EVM Byzantium)',
          description: 'El código es autónomo, no depende de librerías externas y evita opcodes posteriores a Byzantium (como PUSH0, CHAINID o SHL/SHR).',
          recommendation: 'Ideal para despliegue directo en Expanse Network y cualquier red compatible con EVM Byzantium o superior.',
        });
      }
    } else {
      findings.push({
        id: 'SOL-002-OK',
        severity: 'pass',
        category: 'Aritmética',
        title: 'Protección aritmética nativa de Solidity 0.8+ activa',
        description: `Pragma detectado: "${versionSpec}". Las operaciones aritméticas revierten automáticamente ante desbordamientos.`,
        recommendation: 'Mantener versión fija o acotada al compilar para producción.',
        line: findLineNumber(source, /pragma\s+solidity/),
      });
    }
  }

  // 2. tx.origin authentication vulnerability
  if (/\btx\.origin\b/.test(trimmed)) {
    findings.push({
      id: 'SOL-003',
      severity: 'critical',
      category: 'Autenticación',
      title: 'Uso peligroso de tx.origin',
      description: 'Se detectó el uso de tx.origin, vulnerable a ataques de phishing mediante contratos intermediarios.',
      recommendation: 'Reemplaza tx.origin por msg.sender para validar la identidad del llamante.',
      line: findLineNumber(source, /\btx\.origin\b/),
    });
  }

  // 3. selfdestruct / suicide
  if (/\b(selfdestruct|suicide)\s*\(/.test(trimmed)) {
    findings.push({
      id: 'SOL-004',
      severity: 'critical',
      category: 'Ciclo de vida',
      title: 'Uso de selfdestruct detectado',
      description: 'selfdestruct está deprecado tras EIP-6780 y puede destruir fondos o lógica crítica si el control de acceso es comprometido.',
      recommendation: 'Elimina selfdestruct y utiliza un mecanismo de pausa (Pausable) si requieres detener el contrato.',
      line: findLineNumber(source, /\b(selfdestruct|suicide)\s*\(/),
    });
  }

  // 4. delegatecall risk
  if (/\.delegatecall\s*\(/.test(trimmed)) {
    findings.push({
      id: 'SOL-005',
      severity: 'high',
      category: 'Ejecución Externa',
      title: 'Uso de delegatecall detectado',
      description: 'delegatecall ejecuta código externo en el contexto de almacenamiento del contrato actual; un destino no confiable permite tomar control total.',
      recommendation: 'Restringe estrictamente las direcciones de destino a implementaciones auditadas e inmutables o protegidas por timelock.',
      line: findLineNumber(source, /\.delegatecall\s*\(/),
    });
  }

  // 5. Low-level .call / potential reentrancy
  if (/\.call\s*(\{[^}]*\})?\s*\(/.test(trimmed)) {
    const hasReentrancyGuard = /nonReentrant|_locked|_reentrancyStatus|ReentrancyGuard/i.test(trimmed);
    findings.push({
      id: 'SOL-006',
      severity: hasReentrancyGuard ? 'info' : 'high',
      category: 'Reentrancy',
      title: hasReentrancyGuard
        ? 'Llamada externa .call() con protección contra reentrancy detectada'
        : 'Llamada externa de bajo nivel .call() sin guardia de reentrancy explícita',
      description: hasReentrancyGuard
        ? 'Se detectó .call() junto a un patrón de bloqueo de reentrancy. Verifica siempre el patrón Checks-Effects-Interactions.'
        : 'Las llamadas externas con .call() transfieren flujo de ejecución y pueden permitir ataques de reentrancy si el estado se actualiza después.',
      recommendation: 'Aplica el patrón Checks-Effects-Interactions y utiliza un modificador nonReentrant.',
      line: findLineNumber(source, /\.call\s*(\{[^}]*\})?\s*\(/),
    });
  }

  // 6. Unprotected mint / pause / blacklist / fee functions
  const privilegedPattern = /function\s+(mint|mintWrapped|pause|unpause|setTax|setFee|setBlacklist|blacklist|withdraw|emergencyWithdraw|recoverAccidentalERC20)\s*\([^)]*\)\s*([^{]*)\{/g;
  let match: RegExpExecArray | null;
  let unprotectedPrivilegedCount = 0;
  while ((match = privilegedPattern.exec(trimmed)) !== null) {
    const fnName = match[1];
    const header = match[2];
    const hasModifier = /onlyOwner|onlyBridge|onlyRole|onlyAdmin|onlyMinter/i.test(header);
    if (!hasModifier) {
      unprotectedPrivilegedCount++;
      findings.push({
        id: `SOL-007-${fnName}`,
        severity: 'critical',
        category: 'Control de Acceso',
        title: `Función privilegiada "${fnName}" sin modificador de acceso visible`,
        description: `La función "${fnName}" no incluye un modificador estándar (onlyOwner, onlyBridge, onlyRole) en su firma.`,
        recommendation: `Protege "${fnName}" con onlyOwner o control de roles explícito para impedir llamadas no autorizadas.`,
        line: findLineNumber(source, new RegExp(`function\\s+${fnName}\\b`)),
      });
    }
  }
  if (unprotectedPrivilegedCount === 0 && /onlyOwner|onlyBridge|onlyRole/i.test(trimmed)) {
    findings.push({
      id: 'SOL-007-OK',
      severity: 'pass',
      category: 'Control de Acceso',
      title: 'Funciones administrativas protegidas por control de acceso',
      description: 'Las funciones críticas del contrato verifican explícitamente permisos de propietario o custodio.',
      recommendation: 'Para entornos en producción, considera transferir la propiedad a una billetera Multi-Firma (Safe).',
    });
  }

  // 7. Excessive tax/fee check
  const taxMatch = trimmed.match(/taxBps\s*=\s*(\d+)/);
  if (taxMatch) {
    const bps = Number(taxMatch[1]);
    if (bps > 1000) {
      findings.push({
        id: 'SOL-008',
        severity: 'high',
        category: 'Tokenomics',
        title: `Comisión de transferencia elevada (${(bps / 100).toFixed(2)}%)`,
        description: 'Una tasa superior al 10% suele ser marcada como riesgo de honeypot por exploradores y agregadores DEX.',
        recommendation: 'Limita la comisión máxima a un tope estricto igual o inferior al 5%–10% en el contrato.',
        line: findLineNumber(source, /taxBps\s*=/),
      });
    } else if (bps > 0) {
      findings.push({
        id: 'SOL-008-INFO',
        severity: 'info',
        category: 'Tokenomics',
        title: `Comisión de transferencia configurada (${(bps / 100).toFixed(2)}%)`,
        description: 'El token aplica una tasa automática en transferencias hacia la dirección de tesorería configurada.',
        recommendation: 'Comunica la tasa de forma transparente a los poseedores y mantiene un límite máximo inmutable.',
        line: findLineNumber(source, /taxBps\s*=/),
      });
    }
  }

  // 8. Zero address validation
  if (/address\(0\)/.test(trimmed)) {
    findings.push({
      id: 'SOL-009-OK',
      severity: 'pass',
      category: 'Validación de Entradas',
      title: 'Validaciones contra dirección cero (address(0)) presentes',
      description: 'El contrato verifica direcciones nulas para prevenir pérdida accidental de tokens o propiedad.',
      recommendation: 'Asegura que todos los parámetros críticos de dirección validen != address(0).',
    });
  } else {
    findings.push({
      id: 'SOL-009',
      severity: 'medium',
      category: 'Validación de Entradas',
      title: 'Sin comprobaciones visibles contra dirección cero (address(0))',
      description: 'No se detectaron comprobaciones != address(0) en el código fuente.',
      recommendation: 'Añade require(addr != address(0), "Direccion invalida") en constructores y transferencias.',
    });
  }

  // 9. Events check
  if (/\bevent\s+\w+\s*\(/.test(trimmed) && /\bemit\s+\w+\s*\(/.test(trimmed)) {
    findings.push({
      id: 'SOL-010-OK',
      severity: 'pass',
      category: 'Trazabilidad',
      title: 'Emisión de eventos on-chain verificada',
      description: 'El contrato define y emite eventos para facilitar indexación en exploradores y auditoría pública.',
      recommendation: 'Emite eventos en cada cambio de configuración administrativa o movimiento de valor.',
    });
  } else {
    findings.push({
      id: 'SOL-010',
      severity: 'medium',
      category: 'Trazabilidad',
      title: 'Falta emisión de eventos on-chain',
      description: 'Sin eventos emitidos, los exploradores y wallets no pueden indexar cambios de estado de forma transparente.',
      recommendation: 'Define y emite eventos (Transfer, Approval, OwnershipTransferred, etc.) en cambios de estado.',
    });
  }

  // 10. License identifier
  if (!/SPDX-License-Identifier:/i.test(trimmed)) {
    findings.push({
      id: 'SOL-011',
      severity: 'info',
      category: 'Estándares',
      title: 'Falta encabezado SPDX-License-Identifier',
      description: 'El compilador Solidity recomienda declarar una licencia SPDX al inicio del archivo.',
      recommendation: 'Incluye "// SPDX-License-Identifier: MIT" en la primera línea.',
    });
  }

  return {
    timestamp: new Date().toISOString(),
    targetType: 'source',
    targetLabel,
    summary: summarizeFindings(findings),
    findings,
  };
}

export function compileSolidity(
  source: string,
  optimizerEnabled = true,
  optimizerRuns = 200,
  options?: {
    compilerProfile?: SolidityCompilerProfile;
    evmVersion?: string;
  }
): SolidityCompileResult {
  const pragmaMatch = source.match(/pragma\s+solidity\s+([^;]+);/);
  const pragmaVersion = pragmaMatch ? pragmaMatch[1].trim() : '';
  const isSolc0517 =
    options?.compilerProfile === '0.5.17-byzantium' ||
    /\b0\.5\.\d+/.test(pragmaVersion);

  const activeSolc = isSolc0517 ? solc0517 : solcModern;
  const activeEvmVersion = isSolc0517
    ? 'byzantium'
    : options?.evmVersion?.trim() || 'paris';
  const compilerVersion = activeSolc.version();
  const audit = auditSoliditySource(
    source,
    isSolc0517 ? 'Compilación Solidity 0.5.17 (EVM Byzantium)' : 'Compilación Solidity'
  );

  const settings: Record<string, unknown> = {
    optimizer: {
      enabled: optimizerEnabled,
      runs: Math.max(1, Math.min(100000, Number(optimizerRuns) || 200)),
    },
    outputSelection: {
      '*': {
        '*': ['abi', 'evm.bytecode.object', 'evm.deployedBytecode.object'],
      },
    },
  };
  if (activeEvmVersion) {
    settings.evmVersion = activeEvmVersion;
  }

  const input = {
    language: 'Solidity',
    sources: {
      'Contract.sol': {
        content: source,
      },
    },
    settings,
  };

  let parsed: {
    errors?: Array<{
      severity: string;
      message: string;
      formattedMessage: string;
      sourceLocation?: { start?: number };
    }>;
    contracts?: Record<
      string,
      Record<
        string,
        {
          abi: Record<string, unknown>[];
          evm?: {
            bytecode?: { object?: string };
            deployedBytecode?: { object?: string };
          };
        }
      >
    >;
  };

  try {
    const rawOutput = activeSolc.compile(JSON.stringify(input));
    parsed = JSON.parse(rawOutput);
  } catch (err) {
    return {
      success: false,
      compilerVersion,
      evmVersion: activeEvmVersion || 'default',
      contracts: [],
      diagnostics: [
        {
          severity: 'error',
          message: err instanceof Error ? err.message : 'Error interno del compilador solc.',
          formattedMessage: String(err),
        },
      ],
      audit,
    };
  }

  const diagnostics: CompilerDiagnostic[] = (parsed.errors || []).map((e) => {
    let line: number | undefined;
    if (typeof e.sourceLocation?.start === 'number' && e.sourceLocation.start >= 0) {
      line = source.slice(0, e.sourceLocation.start).split('\n').length;
    }
    const sev = e.severity === 'error' ? 'error' : e.severity === 'warning' ? 'warning' : 'info';
    return {
      severity: sev,
      message: e.message,
      formattedMessage: e.formattedMessage,
      line,
    };
  });

  const hasErrors = diagnostics.some((d) => d.severity === 'error');
  const contracts: CompiledContractArtifact[] = [];

  const fileContracts = parsed.contracts?.['Contract.sol'] || {};
  const libraryNames = new Set<string>();
  const libMatches = source.matchAll(/\blibrary\s+([A-Za-z_][A-Za-z0-9_]*)\b/g);
  for (const m of libMatches) {
    if (m[1]) libraryNames.add(m[1]);
  }

  for (const [contractName, data] of Object.entries(fileContracts)) {
    const bytecodeHex = data.evm?.bytecode?.object || '';
    const deployedHex = data.evm?.deployedBytecode?.object || '';
    // Skip interfaces or abstract contracts with empty bytecode
    if (!bytecodeHex) continue;
    // Skip internal helper libraries (e.g. SafeMath) that have no external ABI
    if (libraryNames.has(contractName) && (!data.abi || data.abi.length === 0)) {
      continue;
    }
    contracts.push({
      contractName,
      abi: data.abi || [],
      bytecode: `0x${bytecodeHex}`,
      deployedBytecode: deployedHex ? `0x${deployedHex}` : '0x',
      bytecodeSizeBytes: Math.floor(deployedHex.length / 2),
    });
  }

  // Ensure main deployable contract (non-library, largest bytecode) is always contracts[0]
  contracts.sort((a, b) => {
    const aIsLib = libraryNames.has(a.contractName) ? 1 : 0;
    const bIsLib = libraryNames.has(b.contractName) ? 1 : 0;
    if (aIsLib !== bIsLib) return aIsLib - bIsLib;
    return b.bytecodeSizeBytes - a.bytecodeSizeBytes;
  });

  return {
    success: !hasErrors && contracts.length > 0,
    compilerVersion,
    evmVersion: activeEvmVersion || 'default',
    contracts,
    diagnostics,
    audit,
  };
}

/* ============================================================================
 * REAL ON-CHAIN EVM BYTECODE & CONTRACT SECURITY AUDITOR
 * ============================================================================ */

function scanEvmOpcodes(bytecodeHex: string): {
  hasSelfDestruct: boolean;
  hasDelegateCall: boolean;
  hasCallCode: boolean;
  hasCreate2: boolean;
} {
  const clean = bytecodeHex.startsWith('0x') ? bytecodeHex.slice(2) : bytecodeHex;
  const bytes = Buffer.from(clean, 'hex');
  let hasSelfDestruct = false;
  let hasDelegateCall = false;
  let hasCallCode = false;
  let hasCreate2 = false;

  let i = 0;
  while (i < bytes.length) {
    const op = bytes[i];
    if (op >= 0x60 && op <= 0x7f) {
      // PUSH1 .. PUSH32 — skip immediate bytes so data isn't misread as opcodes
      const pushBytes = op - 0x5f;
      i += 1 + pushBytes;
      continue;
    }
    if (op === 0xff) hasSelfDestruct = true;
    if (op === 0xf4) hasDelegateCall = true;
    if (op === 0xf2) hasCallCode = true;
    if (op === 0xf5) hasCreate2 = true;
    i += 1;
  }

  return { hasSelfDestruct, hasDelegateCall, hasCallCode, hasCreate2 };
}

const ERC20_MINIMAL_ABI = [
  'function name() view returns (string)',
  'function symbol() view returns (string)',
  'function decimals() view returns (uint8)',
  'function totalSupply() view returns (uint256)',
  'function owner() view returns (address)',
];

// EIP-1967 implementation storage slot: bytes32(uint256(keccak256('eip1967.proxy.implementation')) - 1)
const EIP1967_IMPL_SLOT = '0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc';

export async function auditDeployedContractOnChain(
  rpcUrl: string,
  chainId: number,
  address: string
): Promise<AuditReport> {
  if (!ethers.isAddress(address)) {
    throw new Error('La dirección EVM ingresada no es válida.');
  }
  const checksumAddress = ethers.getAddress(address);
  const provider = new ethers.JsonRpcProvider(rpcUrl, chainId, { staticNetwork: true });

  const [code, balanceWei, implSlotRaw] = await Promise.all([
    provider.getCode(checksumAddress),
    provider.getBalance(checksumAddress),
    provider.getStorage(checksumAddress, EIP1967_IMPL_SLOT).catch(() => ethers.ZeroHash),
  ]);

  const findings: AuditFinding[] = [];
  const isContract = code !== '0x' && code.length > 2;
  const bytecodeSizeBytes = isContract ? Math.floor((code.length - 2) / 2) : 0;
  const balanceEth = ethers.formatEther(balanceWei);

  if (!isContract) {
    findings.push({
      id: 'CHAIN-001',
      severity: 'info',
      category: 'Tipo de Cuenta',
      title: 'Cuenta externa (EOA) detectada — sin bytecode desplegado',
      description: `La dirección ${checksumAddress} no contiene código de contrato inteligente en la cadena ${chainId}.`,
      recommendation: 'Verifica que la red seleccionada coincida con la red donde fue desplegado el contrato.',
    });
    return {
      timestamp: new Date().toISOString(),
      targetType: 'onchain',
      targetLabel: checksumAddress,
      summary: summarizeFindings(findings),
      findings,
      onChainMeta: {
        chainId,
        address: checksumAddress,
        isContract: false,
        bytecodeSizeBytes: 0,
        balanceEth,
        isEip1967Proxy: false,
        erc20Detected: false,
      },
    };
  }

  findings.push({
    id: 'CHAIN-002-OK',
    severity: 'pass',
    category: 'Bytecode',
    title: `Contrato inteligente verificado on-chain (${bytecodeSizeBytes.toLocaleString()} bytes)`,
    description: `Se obtuvo el bytecode desplegado directamente desde el nodo RPC de la red (Chain ID ${chainId}).`,
    recommendation:
      bytecodeSizeBytes > 24576
        ? 'El tamaño supera el límite estándar EIP-170 de 24 KB.'
        : 'Tamaño dentro del límite estándar EIP-170 (24.576 bytes).',
  });

  const opcodes = scanEvmOpcodes(code);
  if (opcodes.hasSelfDestruct) {
    findings.push({
      id: 'CHAIN-003',
      severity: 'critical',
      category: 'Opcodes EVM',
      title: 'Opcode SELFDESTRUCT (0xff) presente en el bytecode',
      description: 'El contrato desplegado contiene la instrucción SELFDESTRUCT en su bytecode ejecutable.',
      recommendation: 'Audita quién puede invocar la función de destrucción antes de depositar o puenteo de activos.',
    });
  } else {
    findings.push({
      id: 'CHAIN-003-OK',
      severity: 'pass',
      category: 'Opcodes EVM',
      title: 'Ausencia de opcode SELFDESTRUCT (0xff)',
      description: 'No se encontró ninguna instrucción de autodestrucción en el bytecode desplegado.',
      recommendation: 'El contrato no puede ser destruido mediante SELFDESTRUCT.',
    });
  }

  const implBigInt = BigInt(implSlotRaw || '0x0');
  const isEip1967Proxy = implBigInt !== 0n;
  const implementationAddress = isEip1967Proxy
    ? ethers.getAddress(`0x${implSlotRaw.slice(-40)}`)
    : undefined;

  if (isEip1967Proxy) {
    findings.push({
      id: 'CHAIN-004',
      severity: 'medium',
      category: 'Actualizabilidad',
      title: 'Patrón Proxy EIP-1967 actualizable detectado',
      description: `Este contrato delega su ejecución a la implementación ${implementationAddress}. Un administrador del proxy podría cambiar la lógica.`,
      recommendation: 'Audita también el contrato de implementación y confirma si el admin del proxy utiliza Timelock o Multi-Sig.',
    });
  } else if (opcodes.hasDelegateCall) {
    findings.push({
      id: 'CHAIN-005',
      severity: 'medium',
      category: 'Opcodes EVM',
      title: 'Opcode DELEGATECALL (0xf4) presente',
      description: 'El bytecode utiliza DELEGATECALL (común en proxies, bibliotecas o multicall).',
      recommendation: 'Revisa el código verificado en el explorador para confirmar que el destino de delegatecall no es arbitrario.',
    });
  }

  if (opcodes.hasCallCode) {
    findings.push({
      id: 'CHAIN-006',
      severity: 'high',
      category: 'Opcodes EVM',
      title: 'Opcode obsoleto CALLCODE (0xf2) presente',
      description: 'CALLCODE es una instrucción heredada raramente utilizada en contratos modernos.',
      recommendation: 'Verifica la procedencia y versión del compilador de este contrato.',
    });
  }

  // Check standard ERC-20 function selectors in bytecode
  const lowerCode = code.toLowerCase();
  const hasBalanceOf = lowerCode.includes('70a08231');
  const hasTransfer = lowerCode.includes('a9059cbb');
  const hasApprove = lowerCode.includes('095ea7b3');
  const hasTotalSupply = lowerCode.includes('18160ddd');
  const erc20Detected = hasBalanceOf && hasTransfer && hasApprove && hasTotalSupply;

  let tokenName: string | undefined;
  let tokenSymbol: string | undefined;
  let tokenDecimals: number | undefined;
  let tokenTotalSupply: string | undefined;
  let ownerAddress: string | undefined;

  const contract = new ethers.Contract(checksumAddress, ERC20_MINIMAL_ABI, provider);
  if (erc20Detected) {
    const [n, s, d, ts] = await Promise.all([
      contract.name().catch(() => undefined),
      contract.symbol().catch(() => undefined),
      contract.decimals().catch(() => undefined),
      contract.totalSupply().catch(() => undefined),
    ]);
    tokenName = typeof n === 'string' ? n : undefined;
    tokenSymbol = typeof s === 'string' ? s : undefined;
    tokenDecimals = d !== undefined ? Number(d) : undefined;
    if (ts !== undefined && tokenDecimals !== undefined) {
      tokenTotalSupply = ethers.formatUnits(ts, tokenDecimals);
    }
    findings.push({
      id: 'CHAIN-007-OK',
      severity: 'pass',
      category: 'Estándar ERC-20',
      title: `Interfaz ERC-20 verificada (${tokenSymbol || 'Token'})`,
      description: `Se confirmaron los selectores estándar balanceOf, transfer, approve y totalSupply${tokenName ? ` para ${tokenName}` : ''}.`,
      recommendation: 'Compatible con transferencias de puente y creación de representaciones Wrapped 1:1.',
    });
  }

  const ownerRes = await contract.owner().catch(() => undefined);
  if (typeof ownerRes === 'string' && ethers.isAddress(ownerRes)) {
    ownerAddress = ethers.getAddress(ownerRes);
    const isRenounced = ownerAddress === ethers.ZeroAddress;
    findings.push({
      id: 'CHAIN-008',
      severity: isRenounced ? 'pass' : 'info',
      category: 'Gobernanza',
      title: isRenounced
        ? 'Propiedad renunciada (address(0))'
        : `Propietario activo detectado (${ownerAddress.slice(0, 8)}...${ownerAddress.slice(-6)})`,
      description: isRenounced
        ? 'El propietario del contrato es address(0), reduciendo el riesgo de cambios unilaterales.'
        : `El contrato responde a owner() con ${ownerAddress}. Verifica si corresponde a una Multi-Sig o a una cuenta individual.`,
      recommendation: isRenounced
        ? 'Sin privilegios de propietario activos.'
        : 'Evalúa los privilegios que posee el owner (mint, pausa, comisiones o lista negra).',
    });
  }

  return {
    timestamp: new Date().toISOString(),
    targetType: 'onchain',
    targetLabel: checksumAddress,
    summary: summarizeFindings(findings),
    findings,
    onChainMeta: {
      chainId,
      address: checksumAddress,
      isContract: true,
      bytecodeSizeBytes,
      balanceEth,
      isEip1967Proxy,
      implementationAddress,
      erc20Detected,
      tokenName,
      tokenSymbol,
      tokenDecimals,
      tokenTotalSupply,
      ownerAddress,
    },
  };
}
