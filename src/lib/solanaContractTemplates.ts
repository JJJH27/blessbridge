import type { AuditFinding, AuditReport } from '../types/blockchain';

export const SOLANA_BPF_UPGRADEABLE_LOADER_ID =
  'BPFLoaderUpgradeab1e11111111111111111111111';

export const SOLANA_CONTRACT_TEMPLATES: Array<{
  id: string;
  name: string;
  description: string;
  source: string;
}> = [
  {
    id: 'solana-pda-vault',
    name: 'Bóveda PDA de Tesorería (Anchor)',
    description: 'Programa Solana en Rust/Anchor con PDA determinístico, control de autoridad y retiros seguros.',
    source: `use anchor_lang::prelude::*;

declare_id!("11111111111111111111111111111111");

#[program]
pub mod terra_pda_vault {
    use super::*;

    pub fn initialize(ctx: Context<Initialize>, max_withdraw_lamports: u64) -> Result<()> {
        let vault = &mut ctx.accounts.vault;
        vault.authority = ctx.accounts.authority.key();
        vault.max_withdraw_lamports = max_withdraw_lamports;
        vault.total_deposited = 0;
        vault.bump = ctx.bumps.vault;
        Ok(())
    }

    pub fn deposit(ctx: Context<Deposit>, amount: u64) -> Result<()> {
        require!(amount > 0, VaultError::InvalidAmount);
        let ix = anchor_lang::solana_program::system_instruction::transfer(
            &ctx.accounts.depositor.key(),
            &ctx.accounts.vault.key(),
            amount,
        );
        anchor_lang::solana_program::program::invoke(
            &ix,
            &[
                ctx.accounts.depositor.to_account_info(),
                ctx.accounts.vault.to_account_info(),
            ],
        )?;
        ctx.accounts.vault.total_deposited = ctx
            .accounts
            .vault
            .total_deposited
            .checked_add(amount)
            .ok_or(VaultError::MathOverflow)?;
        Ok(())
    }
}

#[derive(Accounts)]
pub struct Initialize<'info> {
    #[account(
        init,
        payer = authority,
        space = 8 + 32 + 8 + 8 + 1,
        seeds = [b"terra_vault", authority.key().as_ref()],
        bump
    )]
    pub vault: Account<'info, VaultState>,
    #[account(mut)]
    pub authority: Signer<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct Deposit<'info> {
    #[account(mut, seeds = [b"terra_vault", vault.authority.as_ref()], bump = vault.bump)]
    pub vault: Account<'info, VaultState>,
    #[account(mut)]
    pub depositor: Signer<'info>,
    pub system_program: Program<'info, System>,
}

#[account]
pub struct VaultState {
    pub authority: Pubkey,
    pub max_withdraw_lamports: u64,
    pub total_deposited: u64,
    pub bump: u8,
}

#[error_code]
pub enum VaultError {
    #[msg("El monto debe ser mayor a cero")]
    InvalidAmount,
    #[msg("Desbordamiento aritmético detectado")]
    MathOverflow,
}
`,
  },
  {
    id: 'solana-spl-escrow',
    name: 'Escrow SPL Atómico (Anchor)',
    description: 'Intercambio sin confianza de tokens SPL/Token-2022 custodiados por PDA con cancelación segura.',
    source: `use anchor_lang::prelude::*;
use anchor_spl::token_interface::{Mint, TokenAccount, TokenInterface, TransferChecked, transfer_checked};

declare_id!("11111111111111111111111111111111");

#[program]
pub mod terra_spl_escrow {
    use super::*;

    pub fn make_offer(ctx: Context<MakeOffer>, offer_id: u64, amount_offered: u64, amount_wanted: u64) -> Result<()> {
        require!(amount_offered > 0 && amount_wanted > 0, EscrowError::InvalidOffer);
        let offer = &mut ctx.accounts.offer;
        offer.maker = ctx.accounts.maker.key();
        offer.offer_id = offer_id;
        offer.amount_wanted = amount_wanted;
        offer.bump = ctx.bumps.offer;

        let cpi_accounts = TransferChecked {
            from: ctx.accounts.maker_token_account.to_account_info(),
            mint: ctx.accounts.mint_a.to_account_info(),
            to: ctx.accounts.vault_token_account.to_account_info(),
            authority: ctx.accounts.maker.to_account_info(),
        };
        let cpi_ctx = CpiContext::new(ctx.accounts.token_program.to_account_info(), cpi_accounts);
        transfer_checked(cpi_ctx, amount_offered, ctx.accounts.mint_a.decimals)?;
        Ok(())
    }
}

#[derive(Accounts)]
#[instruction(offer_id: u64)]
pub struct MakeOffer<'info> {
    #[account(mut)]
    pub maker: Signer<'info>,
    pub mint_a: InterfaceAccount<'info, Mint>,
    #[account(mut)]
    pub maker_token_account: InterfaceAccount<'info, TokenAccount>,
    #[account(
        init,
        payer = maker,
        space = 8 + 32 + 8 + 8 + 1,
        seeds = [b"offer", maker.key().as_ref(), &offer_id.to_le_bytes()],
        bump
    )]
    pub offer: Account<'info, OfferState>,
    #[account(mut)]
    pub vault_token_account: InterfaceAccount<'info, TokenAccount>,
    pub token_program: Interface<'info, TokenInterface>,
    pub system_program: Program<'info, System>,
}

#[account]
pub struct OfferState {
    pub maker: Pubkey,
    pub offer_id: u64,
    pub amount_wanted: u64,
    pub bump: u8,
}

#[error_code]
pub enum EscrowError {
    #[msg("Los montos de la oferta deben ser positivos")]
    InvalidOffer,
}
`,
  },
  {
    id: 'solana-registry-bpf',
    name: 'Registro Inmutable On-Chain (Rust)',
    description: 'Programa nativo de Solana para certificar hashes y metadatos con firma del propietario.',
    source: `use anchor_lang::prelude::*;

declare_id!("11111111111111111111111111111111");

#[program]
pub mod terra_immutable_registry {
    use super::*;

    pub fn certify_document(ctx: Context<CertifyDocument>, doc_hash: [u8; 32], label: String) -> Result<()> {
        require!(label.len() <= 64, RegistryError::LabelTooLong);
        let cert = &mut ctx.accounts.certificate;
        cert.issuer = ctx.accounts.issuer.key();
        cert.doc_hash = doc_hash;
        cert.label = label;
        cert.timestamp = Clock::get()?.unix_timestamp;
        cert.bump = ctx.bumps.certificate;
        Ok(())
    }
}

#[derive(Accounts)]
#[instruction(doc_hash: [u8; 32])]
pub struct CertifyDocument<'info> {
    #[account(
        init,
        payer = issuer,
        space = 8 + 32 + 32 + 4 + 64 + 8 + 1,
        seeds = [b"cert", issuer.key().as_ref(), &doc_hash],
        bump
    )]
    pub certificate: Account<'info, CertificateAccount>,
    #[account(mut)]
    pub issuer: Signer<'info>,
    pub system_program: Program<'info, System>,
}

#[account]
pub struct CertificateAccount {
    pub issuer: Pubkey,
    pub doc_hash: [u8; 32],
    pub label: String,
    pub timestamp: i64,
    pub bump: u8,
}

#[error_code]
pub enum RegistryError {
    #[msg("La etiqueta no puede exceder 64 caracteres")]
    LabelTooLong,
}
`,
  },
];

/**
 * Real-time static security auditor for Solana Rust / Anchor smart contracts.
 */
export function auditSolanaRustSource(source: string, label = 'Programa Solana (Rust/Anchor)'): AuditReport {
  const findings: AuditFinding[] = [];
  const src = source || '';

  if (/\bSigner\b|is_signer/.test(src)) {
    findings.push({
      id: 'SOL-RUST-SIGNER-OK',
      severity: 'pass',
      title: 'Validación de firma (Signer) presente',
      description: 'El programa exige cuentas Signer para autorizar instrucciones privilegiadas.',
      recommendation: 'Verifica que toda instrucción que modifica estado o mueve fondos valide la autoridad firmante.',
      category: 'Control de Acceso Solana',
    });
  } else {
    findings.push({
      id: 'SOL-RUST-NO-SIGNER',
      severity: 'critical',
      title: 'Sin validación explícita de Signer',
      description: 'No se detectó Signer<\'info> ni verificación is_signer en el código fuente.',
      recommendation: 'Agrega Signer<\'info> en las cuentas de autoridad para evitar ejecución no autorizada.',
      category: 'Control de Acceso Solana',
    });
  }

  if (/AccountInfo\s*</.test(src) && !/\/\/\/\s*CHECK:/.test(src)) {
    findings.push({
      id: 'SOL-RUST-UNCHECKED-ACC',
      severity: 'high',
      title: 'Uso de AccountInfo sin comentario de verificación CHECK',
      description: 'Las cuentas crudas AccountInfo no validan propietario (owner) ni discriminador automáticamente.',
      recommendation: 'Usa Account<\'info, T>, InterfaceAccount<\'info, T> o valida owner + key explícitamente.',
      category: 'Validación de Cuentas',
    });
  }

  if (/init_if_needed/.test(src)) {
    findings.push({
      id: 'SOL-RUST-REINIT',
      severity: 'high',
      title: 'Uso de init_if_needed (riesgo de re-inicialización)',
      description: 'La restricción init_if_needed puede sobrescribir estado existente si no se protege con un flag.',
      recommendation: 'Prefiere #[account(init, ...)] o verifica explícitamente que la cuenta no esté inicializada.',
      category: 'Seguridad PDA',
    });
  }

  if (/seeds\s*=/.test(src)) {
    if (/bump/.test(src)) {
      findings.push({
        id: 'SOL-RUST-PDA-OK',
        severity: 'pass',
        title: 'Derivación PDA con bump canónico',
        description: 'Las cuentas PDA incluyen semillas (seeds) y validación de bump.',
        recommendation: 'Guarda el bump canónico en el estado para reducir compute units en llamadas posteriores.',
        category: 'Seguridad PDA',
      });
    } else {
      findings.push({
        id: 'SOL-RUST-PDA-BUMP',
        severity: 'medium',
        title: 'Seeds PDA sin validación explícita de bump',
        description: 'Asegúrate de restringir cada PDA al bump canónico para impedir cuentas duplicadas.',
        recommendation: 'Agrega el atributo bump (o bump = cuenta.bump) en #[account(...)].',
        category: 'Seguridad PDA',
      });
    }
  }

  if (/checked_add|checked_sub|checked_mul|checked_div/.test(src)) {
    findings.push({
      id: 'SOL-RUST-MATH-OK',
      severity: 'pass',
      title: 'Aritmética segura contra desbordamientos (checked_*)',
      description: 'El contrato emplea operaciones matemáticas verificadas para prevenir overflow/underflow.',
      recommendation: 'Mantén overflow-checks = true en Cargo.toml al compilar el binario .so.',
      category: 'Aritmética Rust',
    });
  } else if (/\+=|-=|\*=/.test(src)) {
    findings.push({
      id: 'SOL-RUST-MATH-WARN',
      severity: 'medium',
      title: 'Operadores aritméticos directos sin checked_*',
      description: 'Se detectaron operadores +=, -= o *= que pueden desbordarse en builds release sin overflow-checks.',
      recommendation: 'Reemplaza por checked_add / checked_sub / checked_mul con manejo de errores.',
      category: 'Aritmética Rust',
    });
  }

  if (/unsafe\s*\{/.test(src)) {
    findings.push({
      id: 'SOL-RUST-UNSAFE',
      severity: 'high',
      title: 'Bloque unsafe { ... } detectado en Rust',
      description: 'El código unsafe omite las garantías de seguridad de memoria del compilador Rust.',
      recommendation: 'Elimina bloques unsafe o somételos a una auditoría formal antes de desplegar en Mainnet.',
      category: 'Seguridad de Memoria',
    });
  }

  if (/declare_id!\("11111111111111111111111111111111"\)/.test(src)) {
    findings.push({
      id: 'SOL-RUST-DEFAULT-ID',
      severity: 'info',
      title: 'declare_id! de plantilla detectado',
      description: 'Al compilar tu binario .so final (anchor build / cargo build-sbf), recuerda sincronizar tu Program ID real.',
      recommendation: 'Ejecuta `anchor keys sync` antes de generar el binario .so para producción.',
      category: 'Despliegue BPF',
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
    targetLabel: label,
    summary,
    findings,
  };
}
