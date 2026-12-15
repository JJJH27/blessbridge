import type { AuditFinding, AuditReport, CustomSolanaTokenConfig } from '../types/blockchain';

export const SOLANA_SPL_TOKEN_PROGRAM_ID = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
export const SOLANA_TOKEN_2022_PROGRAM_ID = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';

export function hasToken2022Extensions(config: CustomSolanaTokenConfig): boolean {
  return (
    config.programStandard === 'token-2022' ||
    config.transferFeeEnabled ||
    config.mintCloseAuthority ||
    config.permanentDelegate ||
    config.nonTransferable ||
    config.defaultAccountFrozen ||
    config.immutableMetadata
  );
}

/**
 * Generates an accurate Rust / Anchor & SPL Token-2022 on-chain program blueprint
 * reflecting the exact Mint Extensions, Authorities, and atomic instruction pipeline
 * that will be signed and executed on Solana.
 */
export function generateSolanaTokenProgramSpec(
  config: CustomSolanaTokenConfig,
  creatorAddress?: string | null
): string {
  const isToken2022 = config.programStandard === 'token-2022';
  const programId = isToken2022 ? SOLANA_TOKEN_2022_PROGRAM_ID : SOLANA_SPL_TOKEN_PROGRAM_ID;
  const payer = creatorAddress || '<PHANTOM_WALLET_PUBKEY>';
  const recipient = config.recipientAddress.trim() || payer;
  const withdrawAuth = config.withdrawFeeAuthority.trim() || payer;
  const safeName = (config.name || 'Terra Solana Token').trim();
  const safeSymbol = (config.symbol || 'TSOL').trim().toUpperCase();
  const safeUri = (config.logoUri || '').trim();
  const safeDesc = (config.description || '').trim();
  const decimals = Math.max(0, Math.min(9, Number(config.decimals) || 0));

  const extensions: string[] = [];
  if (isToken2022) {
    extensions.push('ExtensionType::MetadataPointer');
    if (config.transferFeeEnabled) extensions.push('ExtensionType::TransferFeeConfig');
    if (config.mintCloseAuthority) extensions.push('ExtensionType::MintCloseAuthority');
    if (config.permanentDelegate) extensions.push('ExtensionType::PermanentDelegate');
    if (config.nonTransferable) extensions.push('ExtensionType::NonTransferable');
    if (config.defaultAccountFrozen) extensions.push('ExtensionType::DefaultAccountState');
  }

  const instructions: string[] = [
    `1. system_instruction::create_account(payer = ${payer}, new_account = <MINT_KEYPAIR>, owner = ${programId})`,
  ];
  let step = 2;

  if (isToken2022) {
    instructions.push(
      `${step++}. metadata_pointer::initialize(mint, authority = ${payer}, metadata_address = mint)`
    );
    if (config.transferFeeEnabled) {
      instructions.push(
        `${step++}. transfer_fee::initialize_transfer_fee_config(fee_bps = ${config.transferFeeBps}, max_fee = ${config.maxTransferFee || '0'} ${safeSymbol}, withdraw_authority = ${withdrawAuth})`
      );
    }
    if (config.mintCloseAuthority) {
      instructions.push(`${step++}. initialize_mint_close_authority(mint, close_authority = ${payer})`);
    }
    if (config.permanentDelegate) {
      instructions.push(`${step++}. initialize_permanent_delegate(mint, delegate = ${payer})`);
    }
    if (config.nonTransferable) {
      instructions.push(`${step++}. initialize_non_transferable_mint(mint)`);
    }
    if (config.defaultAccountFrozen) {
      instructions.push(
        `${step++}. default_account_state::initialize_default_account_state(mint, AccountState::Frozen)`
      );
    }
  }

  instructions.push(
    `${step++}. initialize_mint2(mint, decimals = ${decimals}, mint_authority = ${payer}, freeze_authority = ${config.enableFreezeAuthority || config.defaultAccountFrozen ? payer : 'None'})`
  );

  if (isToken2022) {
    instructions.push(
      `${step++}. spl_token_metadata::initialize(name = "${safeName}", symbol = "${safeSymbol}", uri = "${safeUri || '<AUTO_METAPLEX_JSON_URI>'}")`
    );
    if (safeDesc) {
      instructions.push(
        `${step++}. spl_token_metadata::update_field(field = "description", value = "${safeDesc.replace(/"/g, '\\"')}")`
      );
    }
    if (config.immutableMetadata) {
      instructions.push(
        `${step++}. spl_token_metadata::update_authority(new_authority = None) // Inmutable`
      );
    }
  } else {
    instructions.push(
      `${step++}. mpl_token_metadata::create_metadata_account_v3(pda = ["metadata", metaqbxx..., mint], name = "${safeName}", symbol = "${safeSymbol}", uri = "${safeUri || '<AUTO_METAPLEX_JSON_URI>'}", is_mutable = ${!config.immutableMetadata})`
    );
  }

  instructions.push(
    `${step++}. associated_token_account::create_idempotent(payer = ${payer}, owner = ${recipient}, mint)`
  );

  if (config.defaultAccountFrozen && isToken2022) {
    instructions.push(
      `${step++}. thaw_account(account = recipient_ata, mint, freeze_authority = ${payer})`
    );
  }

  instructions.push(
    `${step++}. mint_to_checked(mint, destination = recipient_ata, amount = ${config.initialSupply || '0'} * 10^${decimals}, decimals = ${decimals})`
  );

  if (config.revokeMintAuthority) {
    instructions.push(
      `${step++}. set_authority(mint, AuthorityType::MintTokens, new_authority = None) // Suministro Fijo`
    );
  }

  return `// =========================================================================
// Configuración On-Chain del Contrato / Programa de Token en Solana
// Programa: ${isToken2022 ? 'SPL Token-2022 (Token Extensions Program)' : 'SPL Token Clásico + Metaplex Token Metadata V3'}
// Program ID: ${programId}
${isToken2022 ? '' : '// Metaplex Metadata Program: metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s\n'}// =========================================================================

pub struct SolanaTokenMintConfig {
    pub program_id: Pubkey,           // ${programId}
    pub name: String,                 // "${safeName}"
    pub symbol: String,               // "${safeSymbol}"
    pub uri: String,                  // "${safeUri || '(JSON Metaplex generado automáticamente)'}"
    pub decimals: u8,                 // ${decimals} (máx. 9 en Solana SPL)
    pub initial_supply: u64,          // ${config.initialSupply || '0'} ${safeSymbol}
    pub initial_recipient: Pubkey,    // ${recipient}
    pub mint_authority: Option<Pubkey>,   // ${config.revokeMintAuthority ? 'None (Revocada al desplegar)' : `Some(${payer})`}
    pub freeze_authority: Option<Pubkey>, // ${config.enableFreezeAuthority || config.defaultAccountFrozen ? `Some(${payer})` : 'None (Deshabilitada)'}
    pub metadata_mutable: bool,       // ${!config.immutableMetadata}
}

// Extensiones Mint Activas (${extensions.length}):
${extensions.length > 0 ? extensions.map((e) => `//  - ${e}`).join('\n') : '//  - Ninguna (Estándar SPL Token Clásico)'}

// Pipeline Atómico de Instrucciones On-Chain (${instructions.length} instrucciones):
${instructions.map((ix) => `//  ${ix}`).join('\n')}
`;
}

/**
 * Real-time security audit specifically tailored for Solana SPL / Token-2022 contracts
 * (Mint Authority, Freeze Authority, Transfer Fees, Permanent Delegate, Metadata mutability).
 */
export function auditSolanaTokenConfig(config: CustomSolanaTokenConfig): AuditReport {
  const findings: AuditFinding[] = [];
  const isToken2022 = config.programStandard === 'token-2022';

  if (config.decimals < 0 || config.decimals > 9) {
    findings.push({
      id: 'SOL-DEC-01',
      severity: 'critical',
      title: 'Decimales fuera de rango SPL (0–9)',
      description: `Solana SPL / Token-2022 utiliza montos u64 y requiere decimales entre 0 y 9 (actual: ${config.decimals}).`,
      recommendation: 'Configura los decimales entre 0 y 9 (9 es el estándar de SOL y 6 el de USDC en Solana).',
      category: 'Estándar SPL',
    });
  } else {
    findings.push({
      id: 'SOL-DEC-OK',
      severity: 'pass',
      title: `Decimales SPL válidos (${config.decimals})`,
      description: 'Cumple con el rango seguro u64 del runtime de Solana para evitar desbordamientos.',
      recommendation: 'Sin acción requerida.',
      category: 'Estándar SPL',
    });
  }

  if (config.revokeMintAuthority) {
    findings.push({
      id: 'SOL-MINT-FIXED',
      severity: 'pass',
      title: 'Autoridad de Acuñación revocada (Suministro Fijo Inmutable)',
      description:
        'Tras emitir el suministro inicial, la transacción revoca atómicamente MintAuthority (None), impidiendo inflación futura.',
      recommendation: 'Óptimo para transparencia ante inversores y listados en DEXs como Raydium o Jupiter.',
      category: 'Autoridades Solana',
    });
  } else {
    findings.push({
      id: 'SOL-MINT-ACTIVE',
      severity: 'medium',
      title: 'Autoridad de Acuñación (Mint Authority) permanece activa',
      description:
        'El creador conservará permisos para acuñar nuevos tokens indefinidamente después del despliegue.',
      recommendation:
        'Si buscas un suministro fijo o listar liquidez en DEXs de Solana, activa "Revocar Autoridad de Acuñación".',
      category: 'Autoridades Solana',
    });
  }

  if (config.enableFreezeAuthority || config.defaultAccountFrozen) {
    findings.push({
      id: 'SOL-FREEZE-ACTIVE',
      severity: 'medium',
      title: 'Autoridad de Congelación (Freeze Authority) habilitada',
      description:
        'La cuenta creadora podrá congelar cuentas ATA de usuarios. Algunos pools de liquidez automatizados (Raydium OpenBook) exigen Freeze Authority revocada.',
      recommendation:
        'Mantén esta opción solo si requieres cumplimiento regulatorio (KYC/AML) o congelación ante emergencias.',
      category: 'Autoridades Solana',
    });
  } else {
    findings.push({
      id: 'SOL-FREEZE-REVOKED',
      severity: 'pass',
      title: 'Freeze Authority deshabilitada (Compatible con Pools DEX)',
      description:
        'Ninguna wallet podrá congelar los tokens de los titulares, maximizando la compatibilidad con DEXs de Solana.',
      recommendation: 'Configuración recomendada para tokens públicos descentralizados.',
      category: 'Autoridades Solana',
    });
  }

  if (isToken2022 && config.permanentDelegate) {
    findings.push({
      id: 'SOL-PERM-DELEGATE',
      severity: 'high',
      title: 'Extensión Permanent Delegate activa (Control Total)',
      description:
        'El Delegado Permanente puede transferir o quemar tokens directamente desde cualquier cuenta ATA sin firma del titular.',
      recommendation:
        'Úsalo exclusivamente en activos regulados, RWA o tokens institucionales con política legal explícita.',
      category: 'Token-2022 Extensions',
    });
  }

  if (isToken2022 && config.transferFeeEnabled) {
    if (config.transferFeeBps > 500) {
      findings.push({
        id: 'SOL-FEE-HIGH',
        severity: 'high',
        title: `Comisión de transferencia elevada (${(config.transferFeeBps / 100).toFixed(2)}%)`,
        description:
          'Una comisión superior al 5% mediante TransferFeeConfig puede generar alta fricción en swaps y wallets.',
        recommendation: 'Evalúa mantener la tasa entre 0.1% (10 bps) y 3% (300 bps).',
        category: 'Token-2022 Extensions',
      });
    } else {
      findings.push({
        id: 'SOL-FEE-OK',
        severity: 'info',
        title: `TransferFeeConfig nativo (${(config.transferFeeBps / 100).toFixed(2)}%)`,
        description:
          'La comisión se retiene a nivel de protocolo Token-2022 en cada transferencia sin contratos intermediarios.',
        recommendation: 'Verifica la dirección Base58 de retiro de comisiones antes de firmar.',
        category: 'Token-2022 Extensions',
      });
    }
  }

  if (isToken2022 && config.nonTransferable) {
    findings.push({
      id: 'SOL-SOULBOUND',
      severity: 'info',
      title: 'Token No Transferible (Soulbound Token-2022)',
      description:
        'Los tokens emitidos no podrán transferirse a otras wallets. Ideal para credenciales, membresías o certificados.',
      recommendation: 'Confirma que este activo no está destinado a comercio en exchanges.',
      category: 'Token-2022 Extensions',
    });
  }

  if (isToken2022) {
    findings.push({
      id: 'SOL-META-2022',
      severity: config.immutableMetadata ? 'pass' : 'info',
      title: config.immutableMetadata
        ? 'Metadatos On-Chain Token-2022 Inmutables'
        : 'Metadatos On-Chain Token-2022 Editables',
      description: config.immutableMetadata
        ? 'El nombre, símbolo y URI de imagen quedan sellados permanentemente en la cuenta Mint.'
        : 'El creador podrá actualizar el nombre, símbolo o URI de imagen posteriormente.',
      recommendation: config.logoUri.trim()
        ? 'URI verificada lista para escribirse on-chain.'
        : 'Agrega una URI/URL de imagen o JSON de metadatos para que Phantom y Solscan muestren el logo.',
      category: 'Metadatos Solana',
    });
  } else {
    findings.push({
      id: 'SOL-CLASSIC-SPL',
      severity: 'pass',
      title: 'SPL Token Clásico + Metaplex Token Metadata V3',
      description:
        'Usa TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA junto con la cuenta PDA oficial de Metaplex (metaqbxx...) para que Phantom, Solflare y Solscan muestren nombre, símbolo, logo y saldo exacto.',
      recommendation: config.logoUri.trim()
        ? 'Metadatos Metaplex V3 y JSON de imagen listos para escribirse on-chain.'
        : 'Agrega una URL de imagen PNG/SVG o JSON Metaplex para mostrar el ícono del token en Phantom.',
      category: 'Metadatos Solana',
    });
  }

  const summary = {
    critical: findings.filter((f) => f.severity === 'critical').length,
    high: findings.filter((f) => f.severity === 'high').length,
    medium: findings.filter((f) => f.severity === 'medium').length,
    info: findings.filter((f) => f.severity === 'info').length,
    pass: findings.filter((f) => f.severity === 'pass').length,
  };

  return {
    timestamp: new Date().toISOString(),
    targetType: 'source',
    targetLabel: `${config.name || 'Solana Token'} (${(config.symbol || 'SPL').toUpperCase()}) · ${isToken2022 ? 'Token-2022' : 'SPL Clásico'}`,
    summary,
    findings,
  };
}
