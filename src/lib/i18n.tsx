import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';

export type AppLanguage = 'es' | 'en';

interface LanguageContextValue {
  lang: AppLanguage;
  setLang: (next: AppLanguage) => void;
  toggleLang: () => void;
}

const STORAGE_KEY = 'bless_bridge_lang';

const LanguageContext = createContext<LanguageContextValue>({
  lang: 'es',
  setLang: () => {},
  toggleLang: () => {},
});

export function useLanguage(): LanguageContextValue {
  return useContext(LanguageContext);
}

/**
 * Exact Spanish -> English UI dictionary covering Navigation, Bridge, Exchange,
 * Token Creator, Smart Contracts Studio, Security Audit, Admin Panel, and Wallet Modal.
 */
const ES_TO_EN_EXACT: Record<string, string> = {
  // Brand, Header, Footer & Navigation
  'Puente': 'Bridge',
  'Exchange': 'Exchange',
  'Token ERC-20': 'ERC-20 Token',
  'ERC-20': 'ERC-20',
  'Contratos': 'Contracts',
  'Auditoría': 'Audit',
  'Navegación principal': 'Main navigation',
  'Navegación móvil': 'Mobile navigation',
  'Conectar Wallet': 'Connect Wallet',
  'Conectar Billetera': 'Connect Wallet',
  'Conectar Billetera Web3': 'Connect Web3 Wallet',
  'Conectar MetaMask': 'Connect MetaMask',
  'Conectar Phantom': 'Connect Phantom',
  'Conectar Phantom Wallet (Origen Solana)': 'Connect Phantom Wallet (Solana Origin)',
  'Conectar Wallet Admin': 'Connect Admin Wallet',
  'Conectar Wallet EVM para Desplegar Wrapped': 'Connect EVM Wallet to Deploy Wrapped',
  'Conectar Wallet para Desplegar': 'Connect Wallet to Deploy',
  'Conectar Wallet para Operar': 'Connect Wallet to Trade',
  'Desconectar': 'Disconnect',
  'Desconectar Phantom': 'Disconnect Phantom',
  'Cargando redes configuradas...': 'Loading configured networks...',
  'Bless Bridge and Exchange Web3 · Infraestructura EVM Descentralizada':
    'Bless Bridge and Exchange Web3 · Decentralized EVM Infrastructure',
  'Cifrado AES-256-GCM · Compilador Solidity Oficial · Custodia No-Custodial':
    'AES-256-GCM Encryption · Official Solidity Compiler · Non-Custodial Escrow',

  // Wallet Modal
  'Cerrar ventana': 'Close window',
  'Billetera Web3 Conectada': 'Connected Web3 Wallet',
  'Selecciona tu billetera EVM instalada para leer tus saldos en tiempo real y firmar transacciones on-chain.':
    'Select your installed EVM wallet to read live balances and sign on-chain transactions.',
  'Compatible con estándar EIP-6963 y EIP-1193 (MetaMask, Rabby, Coinbase Wallet, Trust Wallet, Brave Wallet).':
    'Compatible with EIP-6963 and EIP-1193 standards (MetaMask, Rabby, Coinbase Wallet, Trust Wallet, Brave Wallet).',
  'No se detectó MetaMask u otra extensión Web3 en este navegador.':
    'MetaMask or another Web3 extension was not detected in this browser.',
  'Para operar con activos reales en redes EVM, instala MetaMask, Rabby o abre la plataforma desde el navegador móvil integrado de tu wallet.':
    'To trade real assets on EVM networks, install MetaMask, Rabby, or open the platform from your wallet’s built-in mobile browser.',
  'Instalar MetaMask oficial': 'Install official MetaMask',
  'Todas las firmas se ejecutan localmente en tu billetera. Bless Bridge nunca solicita tu frase semilla ni claves privadas.':
    'All signatures execute locally in your wallet. Bless Bridge never requests your seed phrase or private keys.',
  'Todas las firmas se ejecutan localmente en tu billetera. Bless Bridge and Exchange Web3 nunca solicita tu frase semilla ni claves privadas.':
    'All signatures execute locally in your wallet. Bless Bridge and Exchange Web3 never requests your seed phrase or private keys.',
  'Proveedor activo': 'Active provider',
  'Dirección EVM verificada': 'Verified EVM address',
  'Chain ID actual': 'Current Chain ID',
  'Refrescar saldos': 'Refresh balances',
  'Actualizar saldos': 'Refresh balances',
  'Wallet Interna Activa': 'Internal Wallet Active',
  'Conectar Billetera o Wallet Interna': 'Connect Wallet or Internal Wallet',
  'MetaMask / Externa': 'MetaMask / External',
  'Wallet Interna': 'Internal Wallet',
  'Interna': 'Internal',
  'Modo de Transacciones': 'Transaction Mode',
  'Usar mi Wallet Interna': 'Use my Internal Wallet',
  'Usar mi dirección de Wallet Interna para todas las transacciones':
    'Use my Internal Wallet address for all transactions',
  'MetaMask u otra wallet solo se usará para iniciar sesión. Si eres nuevo, crearás una dirección interna única al entrar.':
    'MetaMask or another wallet will only be used to sign in. If you are new, you will create a unique internal address upon entering.',
  'MetaMask / billetera externa se usa únicamente para mantener tu sesión abierta. Todas tus transacciones se firman y ejecutan con tu dirección interna.':
    'MetaMask / external wallet is used solely to keep you logged in. All transactions are signed and executed with your internal address.',
  'Aún no tienes una dirección en tu Wallet Interna':
    'You do not have an Internal Wallet address yet',
  'Crear mi Dirección Interna Nueva': 'Create my New Internal Address',
  'Creando dirección única...': 'Creating unique address...',
  'Red EVM activa': 'Active EVM Network',
  'Tu dirección única de Wallet Interna (para operar)':
    'Your unique Internal Wallet address (for transactions)',
  'Clave Privada (Solo Propietario)': 'Private Key (Owner Only)',
  'Ver clave privada': 'View private key',
  'Ocultar': 'Hide',
  'Oculta': 'Hidden',
  'Confirmar': 'Confirm',
  'Confirma tu contraseña...': 'Confirm your password...',
  'Nunca compartas esta clave privada con nadie.': 'Never share this private key with anyone.',
  'Tu dirección interna es única, está cifrada con AES-256-GCM y solo tú tienes acceso a ella y a su clave privada.':
    'Your internal address is unique, encrypted with AES-256-GCM, and only you have access to it and its private key.',
  'Conecta tu billetera Web3 instalada. Puedes operar directamente con ella o usarla solo para iniciar sesión y transaccionar con tu Wallet Interna.':
    'Connect your installed Web3 wallet. You can transact directly with it or use it solely to sign in and transact with your Internal Wallet.',
  'Accede con tu propia dirección EVM única en la Wallet Interna. Cada usuario tiene su dirección exclusiva cifrada y acceso privado a su clave.':
    'Access your own unique EVM address in the Internal Wallet. Every user has an exclusive encrypted address and private access to their key.',
  'Iniciar Sesión': 'Sign In',
  'Crear Dirección Nueva': 'Create New Address',
  'Usuario': 'Username',
  'Contraseña': 'Password',
  'Confirmar contraseña': 'Confirm password',
  'Mínimo 8 caracteres': 'Minimum 8 characters',
  'Repite tu contraseña': 'Repeat your password',
  'Crear Cuenta y Dirección Interna Nueva': 'Create Account & New Internal Address',
  'Entrar a mi Wallet Interna': 'Enter my Internal Wallet',
  'Generando dirección única...': 'Generating unique address...',
  'Iniciando sesión...': 'Signing in...',
  'Ir a Wallet Interna': 'Go to Internal Wallet',
  'Login → Interna': 'Login → Internal',
  'Conectar': 'Connect',
  'Cada usuario recibe una dirección EVM nueva e irrepetible. Nadie más puede ver ni operar tu dirección ni tu clave privada.':
    'Every user receives a brand-new, non-repeating EVM address. No one else can view or operate your address or private key.',
  'Puedes usar la pestaña «Wallet Interna» sin necesidad de extensiones, o instalar MetaMask / Rabby para conectar tu billetera externa.':
    'You can use the "Internal Wallet" tab without any browser extension, or install MetaMask / Rabby to connect your external wallet.',
  'Depositar': 'Deposit',
  'Retirar': 'Withdraw',
  'Moneda Nativa': 'Native Coin',
  'Moneda nativa': 'Native coin',
  'Saldo Disponible': 'Available Balance',
  'Disponible': 'Available',
  'Sin saldo': 'No balance',
  'Verificar otro contrato': 'Check another contract',
  'Verificar': 'Verify',
  'Saldos por Cadena (Selecciona una red)': 'Balances by Chain (Select a network)',
  'Red seleccionada para depósito': 'Selected network for deposit',
  'Tu dirección única de depósito (Wallet Interna)': 'Your unique deposit address (Internal Wallet)',
  'Copiar dirección': 'Copy address',
  'Dirección copiada': 'Address copied',
  'Ver en explorador': 'View in explorer',
  'Instrucciones de depósito': 'Deposit instructions',
  'Verificar depósitos ahora': 'Check deposits now',
  'Sin activos disponibles para retirar': 'No assets available to withdraw',
  'Ir a Depositar': 'Go to Deposit',
  'Activo a retirar (solo saldos disponibles)': 'Asset to withdraw (available balances only)',
  'Dirección de destino (EVM 0x...)': 'Destination address (EVM 0x...)',
  'Enviando retiro on-chain...': 'Sending on-chain withdrawal...',
  'Seguridad y Respaldo de tu Wallet': 'Wallet Security & Backup',
  'Guárdala en un lugar seguro y nunca la compartas.': 'Store it in a safe place and never share it.',
  'Cambiar a una Billetera Nueva': 'Switch to a New Wallet',
  'Reemplaza tu dirección interna actual por una dirección EVM completamente nueva e irrepetible.':
    'Replace your current internal address with a brand-new, non-repeating EVM address.',
  'Cambiar a otra billetera nueva': 'Switch to another new wallet',
  'Advertencia Importante: Cambio de Billetera': 'Important Warning: Wallet Change',
  'DEBES guardar tu clave privada de acceso de tu billetera actual antes de continuar y no perderla.':
    'You MUST save your current wallet’s private access key before continuing and never lose it.',
  'Al confirmar esta acción, tu cuenta se cambiará permanentemente a una billetera interna nueva con una dirección distinta. La plataforma NO conserva copias de recuperación de tu clave privada anterior y cualquier fondo que quede en tu dirección actual solo podrá recuperarse si guardaste esa clave privada.':
    'By confirming this action, your account will permanently switch to a new internal wallet with a different address. The platform does NOT keep recovery copies of your previous private key, and any funds remaining in your current address can only be recovered if you saved that private key.',
  'Eres absolutamente responsable del resguardo de tu clave privada y tus fondos, y no la plataforma.':
    'You are solely and fully responsible for safeguarding your private key and funds, not the platform.',
  'Billetera actual que será reemplazada:': 'Current wallet to be replaced:',
  'Ver y respaldar mi clave privada actual ahora': 'View and back up my current private key now',
  'Copiar clave actual': 'Copy current key',
  'Mostrar': 'Show',
  'Confirmo que ya guardé la clave privada de mi billetera actual para no perderla y acepto que soy absolutamente responsable de mis claves y fondos, eximiendo de toda responsabilidad a la plataforma.':
    'I confirm that I have already saved my current wallet’s private key so I will not lose it, and I accept full responsibility for my keys and funds, releasing the platform from any liability.',
  'Confirma la contraseña de tu cuenta para autorizar el cambio':
    'Confirm your account password to authorize the change',
  'Tu contraseña actual': 'Your current password',
  'Cambiando billetera...': 'Switching wallet...',
  'Cambiar a Billetera Nueva': 'Switch to New Wallet',
  'Tu billetera interna fue cambiada exitosamente a una dirección nueva.':
    'Your internal wallet was successfully switched to a new address.',
  'Conectar o Crear Wallet Interna': 'Connect or Create Internal Wallet',
  'Activar mi Wallet Interna': 'Activate my Internal Wallet',
  'Crea tu Dirección de Wallet Interna': 'Create your Internal Wallet Address',
  'Activa tu Wallet Interna': 'Activate your Internal Wallet',
  'Inicia sesión para abrir tu Wallet Interna': 'Sign in to open your Internal Wallet',
  'Administra tus monedas nativas y tokens ERC-20 por red, deposita, retira y controla tu propia dirección EVM exclusiva.':
    'Manage your native coins and ERC-20 tokens by network, deposit, withdraw, and control your own exclusive EVM address.',
  'Dirección del contrato ERC-20 (0x...)': 'ERC-20 contract address (0x...)',
  'Solo se muestran los tokens que realmente tienes con saldo mayor a 0. Cuando deposites o recibas tokens en esta red, aparecerán aquí automáticamente.':
    'Only tokens you actually hold with a balance greater than 0 are shown. When you deposit or receive tokens on this network, they will appear here automatically.',
  'Tu Wallet Interna es tu usuario. No necesitas crear nombre de usuario ni contraseña: tu dirección EVM única queda guardada en este navegador para entrar automáticamente cada vez que vuelvas.':
    'Your Internal Wallet is your identity. You do not need a username or password: your unique EVM address stays saved in this browser so you sign in automatically every time you return.',
  'Billetera guardada en este navegador': 'Wallet saved in this browser',
  'Acceso automático': 'Auto sign-in',
  'Acceso automático en este navegador': 'Auto sign-in in this browser',
  'Entrando...': 'Entering...',
  'Entrar a mi Billetera Interna': 'Enter my Internal Wallet',
  'Crear otra Billetera Interna Nueva': 'Create another New Internal Wallet',
  'Crear mi Billetera Interna Nueva': 'Create my New Internal Wallet',
  '¿Ya tienes una clave privada? Importar billetera':
    'Already have a private key? Import wallet',
  'Pega tu clave privada (0x...)': 'Paste your private key (0x...)',
  'Entrar con Clave Privada': 'Enter with Private Key',
  'Cada billetera recibe una dirección EVM única e irrepetible cifrada con AES-256-GCM. Recuerda respaldar tu clave privada para no perder el acceso en otro dispositivo.':
    'Each wallet receives a unique, non-repeating EVM address encrypted with AES-256-GCM. Remember to back up your private key so you never lose access on another device.',
  'Abre tu Wallet Interna guardada': 'Open your saved Internal Wallet',
  'Crea o abre tu Wallet Interna': 'Create or open your Internal Wallet',
  'Tienes una dirección de Wallet Interna guardada en este navegador. Entra directamente con un clic sin usuario ni contraseña, o conéctate con MetaMask / importa otra clave.':
    'You have an Internal Wallet address saved in this browser. Enter directly in one click with no username or password, or connect MetaMask / import another key.',
  'Tu Wallet Interna es tu propio usuario: no necesitas nombre de usuario ni contraseña. Crea tu dirección EVM única con un clic y quedará recordada automáticamente en este navegador.':
    'Your Internal Wallet is your own account: no username or password needed. Create your unique EVM address in one click and it will be remembered automatically in this browser.',
  'Opciones de Billetera': 'Wallet Options',
  'Conectar MetaMask / Importar Clave': 'Connect MetaMask / Import Key',

  // Common UI Controls & Labels
  'Actualizar': 'Refresh',
  'Recargar': 'Reload',
  'Guardar': 'Save',
  'Cancelar': 'Cancel',
  'Editar': 'Edit',
  'Eliminar': 'Delete',
  'Ver': 'View',
  'Copiar': 'Copy',
  'Copiado': 'Copied',
  'Salir': 'Sign Out',
  'Activo': 'Active',
  'Inactivo': 'Inactive',
  'Pausado': 'Paused',
  'Estado': 'Status',
  'Estado On-Chain': 'On-Chain Status',
  'Acción': 'Action',
  'Acciones': 'Actions',
  'Tipo': 'Type',
  'Red': 'Network',
  'Red EVM': 'EVM Network',
  'Red origen': 'Source network',
  'Red destino': 'Destination network',
  'Cadena': 'Chain',
  'Todas las cadenas': 'All chains',
  'Moneda': 'Currency',
  'Precio': 'Price',
  'Cantidad': 'Amount',
  'Cant.': 'Amt.',
  'Total': 'Total',
  'Lado': 'Side',
  'Par': 'Pair',
  'Par activo:': 'Active pair:',
  'Máx': 'Max',
  'Mín': 'Min',
  'Mín:': 'Min:',
  'Completado': 'Completed',
  'Consultando...': 'Querying...',
  'Explorador': 'Explorer',
  'Explorador Origen': 'Source Explorer',
  'Explorador Destino': 'Destination Explorer',
  'Ver en Explorador Origen': 'View on Source Explorer',
  'Ver en Explorador Destino': 'View on Destination Explorer',
  'Ver transacción en explorador': 'View transaction in explorer',
  'Ver contrato en explorador': 'View contract in explorer',
  'Ver contrato origen en explorador': 'View source contract in explorer',
  'Ver Tx en Solscan': 'View Tx on Solscan',
  'Ver Programa en Solscan': 'View Program on Solscan',
  'Ver JSON Metadatos': 'View Metadata JSON',
  'Ver Bono Gas Nativo': 'View Native Gas Bonus',
  'Ver tx Paso 1': 'View Step 1 tx',
  'Limpiar búsqueda': 'Clear search',
  'Restablecer búsqueda y categoría': 'Reset search and category',
  'Seleccionar token...': 'Select token...',
  'Categorías de tokens': 'Token categories',
  'No se encontraron tokens con ese filtro': 'No tokens found with that filter',
  'Seguridad criptográfica verificada': 'Cryptographic security verified',
  'RPC sin respuesta': 'RPC not responding',
  'Bloque Actual': 'Current Block',
  'Gas (Gwei)': 'Gas (Gwei)',

  // Bridge Panel
  'Puente Arquitectónico EVM': 'EVM Architectural Bridge',
  'Transferencias entre cadenas EVM · Respaldo 1:1 en Bóveda · Cifrado AES-256-GCM':
    'Cross-chain EVM transfers · 1:1 Vault Backing · AES-256-GCM Encryption',
  'Transfiere monedas nativas y tokens habilitados entre redes EVM con respaldo 1:1 en la wallet del puente, liberación directa desde reservas bloqueadas y retorno bidireccional verificado on-chain.':
    'Transfer native coins and enabled tokens across EVM networks with 1:1 bridge wallet backing, direct release from locked reserves, and on-chain verified bidirectional return.',
  'Configurar Transferencia Entre Cadenas': 'Configure Cross-Chain Transfer',
  'Intercambiar red de origen y destino': 'Swap source and destination network',
  'Token autorizado a transferir': 'Authorized token to transfer',
  'Monto a transferir': 'Amount to transfer',
  'Monto neto a recibir:': 'Net amount to receive:',
  'Comisión adicional pagada:': 'Additional fee paid:',
  'Fee de entrega en red destino cubierto por la wallet del sistema.':
    'Destination network delivery fee covered by the system wallet.',
  'Fee de Transferencia Entre Cadenas Configurado': 'Configured Cross-Chain Transfer Fee',
  'Operación completada y confirmada on-chain': 'Operation completed and confirmed on-chain',
  'Tx Origen:': 'Source Tx:',
  'Tx Destino:': 'Destination Tx:',
  'Tx Fee Red Destino:': 'Destination Fee Tx:',
  'Reserva Disponible': 'Available Reserve',
  'Saldo Real': 'Real Balance',
  'Saldo Real Bloqueado': 'Real Locked Balance',
  'Saldos Reales Multicadena': 'Real Multichain Balances',
  'Saldos Nativos Bloqueados On-Chain por Red': 'On-Chain Locked Native Balances by Network',
  'Conecta tu billetera Web3 (MetaMask o Phantom) para consultar automáticamente tus saldos nativos en vivo en todas las redes habilitadas en el puente.':
    'Connect your Web3 wallet (MetaMask or Phantom) to automatically query live native balances across all enabled bridge networks.',
  'Se requieren al menos 2 redes habilitadas para el puente':
    'At least 2 enabled networks are required for the bridge',
  'Por seguridad, solo se pueden transferir tokens creados y marcados para el puente por el administrador. Selecciona otra combinación de cadenas con tokens activos.':
    'For security, only tokens created and enabled for the bridge by the administrator can be transferred. Select another chain combination with active tokens.',
  'Rutas disponibles con tokens habilitados:': 'Available routes with enabled tokens:',
  'Selecciona las redes habilitadas y uno de los tokens autorizados para operar 1:1.':
    'Select the enabled networks and one of the authorized tokens to operate 1:1.',
  'Puente multicadena EVM con liquidez bloqueada real':
    'Multichain EVM bridge with real locked liquidity',
  'Phantom es necesario para enviar el activo desde Solana':
    'Phantom is required to send assets from Solana',
  'Dirección Base58 de tu Phantom Wallet...': 'Your Phantom Wallet Base58 address...',
  'Dirección Base58 en Solana...': 'Solana Base58 address...',
  'Dirección Solana Base58...': 'Solana Base58 address...',
  'Transferir Ahora': 'Transfer Now',
  'Iniciar Transferencia': 'Start Transfer',

  // Exchange Panel & Candlestick Chart
  'Exchange Web3 Descentralizado': 'Decentralized Web3 Exchange',
  'Escrow No-Custodial · Prioridad FIFO · Comisiones On-Chain':
    'Non-Custodial Escrow · FIFO Priority · On-Chain Fees',
  'Cargando mercados y contratos del Exchange...': 'Loading Exchange markets and contracts...',
  'Selecciona la cadena donde deseas operar': 'Select the chain where you want to trade',
  'Seleccionar par de intercambio': 'Select trading pair',
  'Libro de Órdenes': 'Order Book',
  'Órdenes de Compra (Bids)': 'Buy Orders (Bids)',
  'Órdenes de Venta (Asks)': 'Sell Orders (Asks)',
  'Sin órdenes de compra abiertas en este par': 'No open buy orders on this pair',
  'Sin órdenes de venta abiertas en este par': 'No open sell orders on this pair',
  'Sin liquidez acumulada en este par todavía': 'No accumulated liquidity on this pair yet',
  'Compra': 'Buy',
  'Venta': 'Sell',
  'Comprar': 'Buy',
  'Vender': 'Sell',
  'Límite': 'Limit',
  'Mercado': 'Market',
  'Orden Límite': 'Limit Order',
  'Orden de Mercado': 'Market Order',
  'Ambos': 'Both',
  'Compras': 'Buys',
  'Ventas': 'Sells',
  'Mejor Compra': 'Best Bid',
  'Mejor Venta': 'Best Ask',
  'Precio Ref.': 'Ref. Price',
  'Vol. Total:': 'Total Vol.:',
  'Total de la Orden': 'Order Total',
  'Comisión al publicar orden': 'Order placement fee',
  'Comisión (Compra / Venta)': 'Fee (Buy / Sell)',
  'Recibirás neto al ejecutarse': 'Net received upon execution',
  'La comisión solo se descuenta cuando se ejecuta el intercambio y va incluida en la misma transacción (sin transacción extra ni doble gasto de gas).':
    'The fee is only charged when the trade executes and is included in the same transaction (no extra transaction or double gas spend).',
  'Ingresa monto para verificar aprobación': 'Enter amount to check approval',
  'Actualizar permiso ERC-20': 'Refresh ERC-20 allowance',
  'Mis Órdenes Abiertas': 'My Open Orders',
  'Historial de Trades': 'Trade History',
  'Historial de Operaciones': 'Trade History',
  'Seguridad On-Chain': 'On-Chain Security',
  'Seguridad del Contrato': 'Contract Security',
  'Conecta tu wallet para ver y administrar tus órdenes abiertas en este par.':
    'Connect your wallet to view and manage your open orders on this pair.',
  'No tienes órdenes abiertas en este par.': 'You have no open orders on this pair.',
  'No tienes órdenes finalizadas o canceladas en este par todavía.':
    'You have no completed or cancelled orders on this pair yet.',
  'Cancelar Orden': 'Cancel Order',
  'Hora / Tx': 'Time / Tx',
  'Prioridad FIFO': 'FIFO Priority',
  'Prioridad FIFO y Anti-Trampa': 'FIFO Priority & Anti-Tampering',
  'Ver cola FIFO de órdenes a este precio': 'View FIFO order queue at this price',
  'Cola de prioridad FIFO (se llena de arriba hacia abajo):':
    'FIFO priority queue (filled from top to bottom):',
  'Haz clic en cualquier nivel de precio para operar su volumen acumulado respetando el orden FIFO.':
    'Click any price level to trade its accumulated volume respecting FIFO order.',
  'Velas (OHLC + Volumen)': 'Candlesticks (OHLC + Volume)',
  'Profundidad de Libro': 'Order Book Depth',
  'Intervalo de velas': 'Candle interval',
  'Gráfico sincronizado 100% con operaciones reales on-chain':
    'Chart 100% synchronized with real on-chain trades',
  'Esperando primera operación ejecutada on-chain para generar velas reales':
    'Waiting for the first on-chain trade to generate real candles',
  'Historial real verificado por bloque que alimenta el gráfico de velas':
    'Real block-verified trade history powering the candlestick chart',
  'La curva de profundidad se dibujará en tiempo real en cuanto existan órdenes límite de compra o venta activas en el contrato inteligente.':
    'The depth curve will render in real time as soon as active buy or sell limit orders exist on the smart contract.',
  'Escrow 100% No Custodial': '100% Non-Custodial Escrow',
  'El contrato no contiene ninguna función de retiro administrativo. Solo el creador de cada orden puede cancelarla y recuperar sus fondos, incluso si el exchange se pausa.':
    'The contract contains no admin withdrawal function. Only each order’s creator can cancel it and recover funds, even if the exchange is paused.',
  'Comisiones Transparentes e Inmutables': 'Transparent & Immutable Fees',
  'Tope on-chain 5% max': '5% max on-chain cap',
  'Órdenes al mismo precio respetan prioridad estricta de llegada (FIFO). Bloqueo contra reentrancy (CEI), verificación de saldo exacto ERC-20 y bloqueo de auto-operaciones.':
    'Orders at the same price strictly follow arrival priority (FIFO). Reentrancy guard (CEI), exact ERC-20 balance check, and self-trade prevention.',
  'Falta contrato en red': 'Missing contract on network',
  'Procesando orden Web3...': 'Processing Web3 order...',
  'Apertura': 'Open',
  'Máximo': 'High',
  'Mínimo': 'Low',
  'Cierre': 'Close',
  'Volumen': 'Volume',
  'Todos': 'All',
  'Total / Máx': 'All / Max',

  // Token Creator Panel
  'Fábrica de Tokens ERC-20 y SPL': 'ERC-20 & SPL Token Factory',
  'Creador de Tokens ERC-20 y Solana SPL': 'ERC-20 & Solana SPL Token Creator',
  'Nombre del token': 'Token name',
  'Símbolo (Ticker)': 'Symbol (Ticker)',
  'Decimales': 'Decimals',
  'Decimales (0 – 18)': 'Decimals (0 – 18)',
  'Decimales SPL (0 – 9)': 'SPL Decimals (0 – 9)',
  'Suministro inicial': 'Initial supply',
  'Suministro máximo (Capped)': 'Maximum supply (Capped)',
  'Comportamiento y Módulos de Seguridad': 'Behavior & Security Modules',
  'Parámetros de Módulos Seleccionados': 'Selected Module Parameters',
  'Parámetros de TransferFeeConfig (Token-2022)': 'TransferFeeConfig Parameters (Token-2022)',
  'Dirección de tesorería': 'Treasury address',
  'Monto máximo por transferencia': 'Maximum transfer amount',
  'Estándar de Compilación Solidity y Target EVM': 'Solidity Compiler Standard & EVM Target',
  'Perfil de Compilador Solidity': 'Solidity Compiler Profile',
  'Solidity ^0.8.20 (EVM Moderno · Estándar)': 'Solidity ^0.8.20 (Modern EVM · Standard)',
  'Solidity ^0.8.20 (EVM Moderno)': 'Solidity ^0.8.20 (Modern EVM)',
  'Solidity 0.5.17 · EVM Byzantium (Expanse Network y redes clásicas)':
    'Solidity 0.5.17 · EVM Byzantium (Expanse Network & classic chains)',
  'Solidity 0.5.17 · EVM Byzantium': 'Solidity 0.5.17 · EVM Byzantium',
  'Solidity 0.5.17 · EVM Target Byzantium': 'Solidity 0.5.17 · EVM Target Byzantium',
  'Compilar y Auditar': 'Compile & Audit',
  'Compilando...': 'Compiling...',
  'Desplegar Token': 'Deploy Token',
  'Despliegue On-Chain': 'On-Chain Deployment',
  'Código fuente Solidity': 'Solidity Source Code',
  'Código Solidity': 'Solidity Code',
  'Diagnósticos del Compilador': 'Compiler Diagnostics',
  'Tamaño de Bytecode': 'Bytecode Size',
  'Tamaño Bytecode BPF': 'BPF Bytecode Size',
  'Runs del optimizador:': 'Optimizer runs:',
  'Estándar del Programa (Contrato Solana)': 'Program Standard (Solana Contract)',
  'SPL Token Clásico + Metaplex V3': 'Classic SPL Token + Metaplex V3',
  'Token-2022 (Token Extensions)': 'Token-2022 (Token Extensions)',
  'URI / URL de Imagen del Token (Logo para MetaMask y Wallets)':
    'Token Image URI / URL (Logo for MetaMask & Wallets)',
  'URI / URL de Imagen del Token (se mostrará en el puente y en MetaMask)':
    'Token Image URI / URL (displayed in Bridge and MetaMask)',
  'URI / URL de Imagen o Metadatos JSON Metaplex (Logo en Phantom y Solscan)':
    'Image URI / URL or Metaplex JSON Metadata (Logo in Phantom & Solscan)',
  'Descripción del Token (opcional, incluida en metadatos on-chain / JSON)':
    'Token Description (optional, included in on-chain / JSON metadata)',
  'Descripción breve para wallets Solana (Phantom, Solflare y Solscan)':
    'Short description for Solana wallets (Phantom, Solflare & Solscan)',
  'Dirección receptora del suministro inicial (Solana Base58)':
    'Initial supply recipient address (Solana Base58)',
  'Dirección Solana Base58 que podrá retirar las comisiones retenidas':
    'Solana Base58 address authorized to withdraw withheld fees',
  'Cuenta Token (ATA):': 'Token Account (ATA):',
  'Cuenta Metadatos PDA:': 'Metadata PDA Account:',
  'Cantidad acuñada:': 'Minted amount:',
  'Estándar universal con PDA oficial Metaplex V3 para mostrar nombre, símbolo, logo y saldo en Phantom y DEXs.':
    'Universal standard with official Metaplex V3 PDA to show name, symbol, logo, and balance in Phantom and DEXs.',
  'Si pegas una imagen directa (PNG/SVG/IPFS), generamos y publicamos automáticamente el JSON oficial Metaplex para que Phantom muestre el nombre, símbolo, logo y saldo correctamente.':
    'If you paste a direct image (PNG/SVG/IPFS), we automatically generate and publish the official Metaplex JSON so Phantom displays name, symbol, logo, and balance properly.',
  'Estándar ERC-20 autocontenido con protección aritmética nativa para Ethereum, Arbitrum, Polygon, BSC, Base y Optimism.':
    'Self-contained ERC-20 standard with native arithmetic protection for Ethereum, Arbitrum, Polygon, BSC, Base, and Optimism.',
  'Contrato ERC-20 100% independiente sin OpenZeppelin ni dependencias externas (SafeMath, ReentrancyGuard y seguridad integrada). Ideal para':
    '100% standalone ERC-20 contract with zero OpenZeppelin or external dependencies (SafeMath, ReentrancyGuard, and built-in security). Ideal for',

  // Smart Contract Deployer Studio
  'Editor Solidity (.sol)': 'Solidity Editor (.sol)',
  'Editor Solana Rust / Anchor (.rs)': 'Solana Rust / Anchor Editor (.rs)',
  'Código fuente Rust / Anchor Solana': 'Solana Rust / Anchor Source Code',
  'Cargar .sol': 'Load .sol',
  'Cargar .rs': 'Load .rs',
  'Contrato compilado a desplegar': 'Compiled contract to deploy',
  'Verificación On-Chain de Programas en Solana': 'On-Chain Solana Program Verification',
  'Consulta en vivo cualquier Program ID en Solana Mainnet (ejecutable, autoridad de actualización, ProgramData y renta bloqueada).':
    'Live-query any Program ID on Solana Mainnet (executable status, upgrade authority, ProgramData, and locked rent).',
  'Program ID:': 'Program ID:',
  'ProgramData:': 'ProgramData:',
  'Cuenta ProgramData': 'ProgramData Account',
  'Upgrade Authority': 'Upgrade Authority',
  'Owner (Loader Program)': 'Owner (Loader Program)',
  'Saldo Renta (SOL)': 'Rent Balance (SOL)',
  'Último Slot Desplegado': 'Last Deployed Slot',
  'Despliegue Inmutable:': 'Immutable Deployment:',
  'Formato ELF64 little-endian generado por Anchor o Rust SBF (máx. 512 KB)':
    'Little-endian ELF64 format generated by Anchor or Rust SBF (max 512 KB)',
  'Ingresa un Program ID Base58 (ej. TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb)':
    'Enter a Base58 Program ID (e.g. TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb)',

  // Security Audit Panel
  'Auditoría de Seguridad': 'Security Audit',
  'Portafolio y Registro': 'Portfolio & Ledger',
  'Inspecciona el bytecode real de cualquier contrato desplegado en redes EVM, analiza código Solidity antes de interactuar y consulta tu portafolio cifrado.':
    'Inspect real bytecode of any deployed contract on EVM networks, analyze Solidity source before interacting, and view your encrypted portfolio.',
  'Conecta tu billetera Web3 para inspeccionar tus saldos y tu historial cifrado de operaciones.':
    'Connect your Web3 wallet to inspect your balances and encrypted transaction history.',
  'Historial Cifrado de Operaciones (AES-256-GCM)': 'Encrypted Transaction History (AES-256-GCM)',
  'Huella SHA-256 del sobre cifrado AES-256-GCM': 'SHA-256 fingerprint of AES-256-GCM encrypted envelope',
  'Dirección del Contrato Inteligente (0x...)': 'Smart Contract Address (0x...)',
  'Pega aquí tu código fuente Solidity (^0.8.20) para auditar control de acceso, reentrancy, tx.origin, selfdestruct y validaciones...':
    'Paste your Solidity (^0.8.20) source code here to audit access control, reentrancy, tx.origin, selfdestruct, and validations...',
  'Sin hallazgos registrados. Ejecuta un análisis para inspeccionar el código o contrato.':
    'No findings recorded. Run an analysis to inspect the code or contract.',
  'Recomendación:': 'Recommendation:',
  'Protecciones de Seguridad': 'Security Protections',
  'Tipo detectado': 'Detected type',
  'Proxy EIP-1967': 'EIP-1967 Proxy',
  'Saldo nativo del contrato': 'Contract native balance',

  // Admin Panel & Admin Exchange Section
  'Panel del Administrador Único': 'Single Administrator Panel',
  'Control centralizado de redes EVM habilitadas en el puente, creación de tokens Wrapped y bóveda interna permanente.':
    'Centralized control of enabled EVM bridge networks, Wrapped token creation, and permanent internal vault.',
  'Clave maestra de administrador': 'Administrator master key',
  'Clave maestra actual': 'Current master key',
  'Nueva clave maestra (mín. 10 chars)': 'New master key (min. 10 chars)',
  'Confirmar Clave Maestra': 'Confirm Master Key',
  'Rotar Clave Maestra del Administrador Único': 'Rotate Administrator Master Key',
  'Verificando integridad criptográfica de la bóveda del administrador...':
    'Verifying cryptographic integrity of the administrator vault...',
  'Bóveda Admin (admin.vault.json)': 'Admin Vault (admin.vault.json)',
  'Persistencia Local (networks.json)': 'Local Persistence (networks.json)',
  'Redes EVM Configuradas en Disco': 'EVM Networks Configured on Disk',
  'Tipo de Red': 'Network Type',
  'EVM (Ethereum / L2)': 'EVM (Ethereum / L2)',
  'Solana (SVM / SPL)': 'Solana (SVM / SPL)',
  'Nombre completo': 'Full name',
  'Nombre corto': 'Short name',
  'Chain ID': 'Chain ID',
  'Chain ID (decimal)': 'Chain ID (decimal)',
  'Símbolo moneda': 'Currency symbol',
  'Nombre moneda nativa': 'Native currency name',
  'URL RPC JSON-RPC': 'JSON-RPC URL',
  'URL Explorador': 'Explorer URL',
  'URI / URL de Imagen de la Red (Logo de la Cadena, opcional)':
    'Network Image URI / URL (Chain Logo, optional)',
  'Dirección del Contrato de Bóveda del Puente en esta red (opcional)':
    'Bridge Vault Contract Address on this network (optional)',
  'Red de pruebas (Testnet)': 'Test network (Testnet)',
  'Red habilitada en la plataforma': 'Network enabled on platform',
  'Habilitar para Puente': 'Enable for Bridge',
  'Usar en Puente': 'Use in Bridge',
  'Mostrar para usar en el Puente': 'Show for Bridge use',
  'Soporta emisión de tokens Wrapped 1:1': 'Supports 1:1 Wrapped token issuance',
  'Dirección Única y Permanente de la Wallet del Puente (No cambia)':
    'Permanent Bridge Wallet Address (Unchanging)',
  'Wallet única y permanente de la aplicación que recibe, bloquea y libera fondos entre redes EVM.':
    'Permanent application wallet that receives, locks, and releases funds across EVM networks.',
  'Consultando dirección y saldos de la bóveda interna permanente...':
    'Querying permanent internal vault address and balances...',
  'Dirección EVM permanente:': 'Permanent EVM address:',
  'Dirección Solana permanente:': 'Permanent Solana address:',
  'Ver Claves Privadas': 'View Private Keys',
  'Ocultar Claves Privadas': 'Hide Private Keys',
  'Clave Privada EVM de la Wallet del Puente': 'Bridge Wallet EVM Private Key',
  'Clave Privada Solana (Base58) de la Wallet del Puente': 'Bridge Wallet Solana Private Key (Base58)',
  'Confirma tu clave maestra de administrador para descifrar las claves privadas de las wallets permanentes del puente (EVM y Solana):':
    'Confirm your administrator master key to decrypt the permanent bridge wallet private keys (EVM and Solana):',
  'Crear Token Wrapped 1:1': 'Create 1:1 Wrapped Token',
  'Crear y Desplegar Nuevo Token Wrapped 1:1 (Solo Admin)':
    'Create & Deploy New 1:1 Wrapped Token (Admin Only)',
  'Activo original a envolver': 'Original asset to wrap',
  'Dirección del contrato ERC-20 en cadena origen (0x...)': 'Source chain ERC-20 contract address (0x...)',
  'Tokens Wrapped Creados': 'Created Wrapped Tokens',
  'Tokens Wrapped Creados y Puentes Entre Tokens Existentes':
    'Created Wrapped Tokens & Existing Token Bridges',
  'Puente Entre Tokens Existentes': 'Existing Token Bridge',
  'Configurar Puente Directo Entre Tokens Existentes (o Moneda Nativa ↔ Token Existente)':
    'Configure Direct Bridge Between Existing Tokens (or Native Coin ↔ Existing Token)',
  'Ruta Bidireccional': 'Bidirectional Route',
  'Seleccionar Red A': 'Select Network A',
  'Seleccionar Red B': 'Select Network B',
  'Puente bidireccional configurado y habilitado exitosamente':
    'Bidirectional bridge configured and enabled successfully',
  'Contrato Wrapped:': 'Wrapped Contract:',
  'Contratos Vinculados': 'Linked Contracts',
  'Registro Verificado de Monedas y Tokens ERC-20 Bloqueados':
    'Verified Registry of Locked Coins & ERC-20 Tokens',
  'Total Bloqueado': 'Total Locked',
  'Activo / Puente': 'Asset / Bridge',
  'Contrato / Tipo': 'Contract / Type',
  'Comisiones Adicionales de Creación (Tokens y Contratos)':
    'Additional Creation Fees (Tokens & Contracts)',
  'Direcciones Receptoras de Comisiones Adicionales': 'Additional Fee Recipient Addresses',
  'Dirección Receptora EVM por defecto (0x...)': 'Default EVM Recipient Address (0x...)',
  'Dirección Receptora Solana por defecto (Base58)': 'Default Solana Recipient Address (Base58)',
  'Dirección Receptora Específica (opcional)': 'Specific Recipient Address (optional)',
  'Fee Crear Token': 'Token Creation Fee',
  'Fee Crear Contrato': 'Contract Creation Fee',
  'Fee Destino (Sistema)': 'Destination Fee (System)',
  'Configuración de Fee por Transferencia Entre Cadenas y Pre-Validación Wrapped':
    'Cross-Chain Transfer Fee & Wrapped Pre-Validation Settings',
  'Cobrar Fee en Transferencias Entre Cadenas (Bridge)': 'Charge Fee on Cross-Chain Transfers (Bridge)',
  'Tipo de Fee (Cantidad Fija o Porcentaje %)': 'Fee Type (Fixed Amount or Percentage %)',
  'En Cantidad Fija (unidades del activo)': 'Fixed Amount (asset units)',
  'En Porcentaje (% del monto transferido)': 'Percentage (% of transferred amount)',
  '¿A qué cadena se cobrará el fee?': 'Which chain should be charged the fee?',
  'A la cadena que envía (Origen)': 'Sending chain (Source)',
  'A la cadena que recibe (Destino)': 'Receiving chain (Destination)',
  'Dirección Receptora de los Fees Cobrados': 'Fee Recipient Address',
  'Dirección Receptora EVM (0x...)': 'EVM Recipient Address (0x...)',
  'Dirección Receptora Solana (Base58)': 'Solana Recipient Address (Base58)',
  'Dirección Receptora de Comisiones (EVM 0x...)': 'Fee Recipient Address (EVM 0x...)',
  'Junto con la transacción (sin doble gasto de gas)': 'Together with transaction (no double gas spend)',
  'Pago previo separado obligatorio (bloquea si no se paga primero)':
    'Mandatory separate pre-payment (blocks unless paid first)',
  'Pagar fee de transferencia en destino con la wallet del sistema':
    'Pay destination transfer fee with system wallet',
  'Comportamiento al Crear un Token Wrapped de una Cadena a Otra (Admin)':
    'Behavior When Creating a Wrapped Token Across Chains (Admin)',
  'Pre-validar cadena receptora antes de cobrar en la que envía':
    'Pre-validate receiving chain before charging sending chain',
  'Revisar primero cadena receptora antes de cobrar en la cadena que envía (Recomendado)':
    'Check receiving chain first before charging sending chain (Recommended)',
  'Exchange Web3 (Libro de Órdenes On-Chain · Pares y Comisiones)':
    'Web3 Exchange (On-Chain Order Book · Pairs & Fees)',
  'Despliega el contrato no-custodial del Exchange por red, configura comisiones de compra y venta (por defecto 0.1%) y define los pares disponibles con tokens de la plataforma, monedas nativas o cualquier contrato ERC-20 externo.':
    'Deploy the non-custodial Exchange contract per network, configure buy and sell fees (default 0.1%), and define available pairs with platform tokens, native coins, or any external ERC-20 contract.',
  'Comisión de Compra (%)': 'Buy Fee (%)',
  'Comisión de Venta (%)': 'Sell Fee (%)',
  'Por defecto 0.1% en compra y 0.1% en venta. El contrato impone un tope máximo inmutable del 5% para proteger a los usuarios.':
    'Default 0.1% buy and 0.1% sell. The contract enforces an immutable 5% maximum cap to protect users.',
  'Guardar Comisiones en Bóveda': 'Save Fees to Vault',
  'Guardando...': 'Saving...',
  '2. Contrato Inteligente Web3 por Cadena (BlessOrderBookExchange)':
    '2. Web3 Smart Contract per Chain (BlessOrderBookExchange)',
  'Cadena EVM a Configurar': 'EVM Chain to Configure',
  'Editar Código': 'Edit Code',
  'Edición Activa': 'Editing Active',
  'Editado': 'Edited',
  'Restaurar Original': 'Restore Original',
  'Errores de compilación detectados:': 'Compilation errors detected:',
  'O vincular contrato existente (0x...)': 'Or link existing contract (0x...)',
  'Usar contrato existente': 'Use existing contract',
  'Por Contrato': 'By Contract',
  'Dirección ERC-20 en esta cadena (0x...)': 'ERC-20 address on this chain (0x...)',
  'Icono / Imagen personalizada (Opcional · HTTPS o ipfs://)':
    'Custom Icon / Image (Optional · HTTPS or ipfs://)',
  'Eliminar par': 'Delete pair',
  'Wallet para pagar el fee de red con Solana': 'Wallet to pay Solana network fee',
  'Cupo Total de Creación de Tokens en la Plataforma': 'Platform Token Creation Quota',
  'Se alcanzó el límite máximo configurado por el administrador.':
    'The maximum limit configured by the administrator has been reached.',
  'Creación habilitada sin límite numérico configurado.':
    'Token creation enabled with no numeric limit configured.',
  'Tokens Creados': 'Tokens Created',
  'Límite Total': 'Total Limit',
  'Sin límite': 'Unlimited',
  'Despliega el listado para explorar su dashboard, contrato, redes sociales y pares del Exchange':
    'Expand the list to explore its dashboard, contract, social links, and Exchange pairs',
  'Ver tokens': 'View tokens',
  'Ocultar listado': 'Hide list',
  'Aún no se han desplegado tokens en esta plataforma. Cuando crees un token aparecerá aquí con su imagen, contrato y enlaces.':
    'No tokens have been deployed on this platform yet. Once you create a token, it will appear here with its image, contract, and links.',
  'Buscar por nombre, símbolo, red o contrato...':
    'Search by name, symbol, network, or contract...',
  'Suministro Inicial': 'Initial Supply',
  'Creador': 'Creator',
  'Dirección del Contrato del Token': 'Token Contract Address',
  'Contrato / Dirección Mint Solana': 'Contract / Solana Mint Address',
  'Proyecto y Redes Sociales (On-Chain)': 'Project & Social Links (On-Chain)',
  'Sitio Web del Proyecto': 'Project Website',
  'Este token no tiene dirección de proyecto ni redes sociales configuradas.':
    'This token has no project website or social links configured.',
  'Pares Activos en el Exchange Web3': 'Active Pairs on Web3 Exchange',
  'Aún no hay pares activos para este token en el Exchange Web3.':
    'There are no active pairs for this token on the Web3 Exchange yet.',
  'Dirección del Proyecto y Redes Sociales (Guardado en el Contrato)':
    'Project Website & Social Links (Saved in Contract)',
  'Dirección del Proyecto y Redes Sociales (Guardado en Metadatos On-Chain / URI)':
    'Project Website & Social Links (Saved in On-Chain Metadata / URI)',
  'Se almacenan en los metadatos on-chain de Token-2022 y en el JSON oficial Metaplex.':
    'Stored in Token-2022 on-chain metadata and official Metaplex JSON.',
  'Dirección del Proyecto (Sitio Web / URL)': 'Project Address (Website / URL)',
  'Límite de tokens alcanzado': 'Token limit reached',
  'Límite Total de Creación de Tokens (Fábrica de Tokens)':
    'Total Token Creation Limit (Token Factory)',
  'Controla la cantidad máxima de tokens que se pueden crear en toda la plataforma. Usa 0 para permitir creación ilimitada.':
    'Controls the maximum number of tokens that can be created across the platform. Use 0 to allow unlimited creation.',
  'Tokens Creados Actualmente': 'Currently Created Tokens',
  'Límite Máximo Total de Tokens (0 = Sin límite)': 'Maximum Total Token Limit (0 = Unlimited)',
  'Guardar Límite de Tokens': 'Save Token Limit',
  'Guardando límite...': 'Saving limit...',
  'Eliminando...': 'Deleting...',
  'Eliminar este token del puente para dar paso a otros':
    'Remove this token from the bridge to make room for others',
};

/**
 * Pattern-based Spanish -> English translations for dynamic interpolated strings.
 */
const ES_TO_EN_PATTERNS: Array<[RegExp, (...args: string[]) => string]> = [
  [/^Colocar Orden de Compra \((.+)\)$/, (_m, sym) => `Place Buy Order (${sym})`],
  [/^Colocar Orden de Venta \((.+)\)$/, (_m, sym) => `Place Sell Order (${sym})`],
  [/^1\/2 · Aprobar (.+) para Exchange$/, (_m, sym) => `1/2 · Approve ${sym} for Exchange`],
  [/^Aprobando (.+)\.\.\.$/, (_m, sym) => `Approving ${sym}...`],
  [/^2\/2 · Publicar Orden de Compra \((.+)\)( ahora)?$/, (_m, sym, now) => `2/2 · Publish Buy Order (${sym})${now ? ' now' : ''}`],
  [/^2\/2 · Publicar Orden de Venta \((.+)\)( ahora)?$/, (_m, sym, now) => `2/2 · Publish Sell Order (${sym})${now ? ' now' : ''}`],
  [/^Permiso ERC-20 \((.+)\):\s*$/, (_m, sym) => `ERC-20 Allowance (${sym}): `],
  [/^Paso 1 requerido \(actual:\s*(.+)\)$/, (_m, cur) => `Step 1 required (current: ${cur})`],
  [/^✓ Listo \((.+)\)$/, (_m, amt) => `✓ Ready (${amt})`],
  [/^Mis Órdenes Abiertas \((\d+)\)$/, (_m, n) => `My Open Orders (${n})`],
  [/^Historial de Trades \((\d+)\)$/, (_m, n) => `Trade History (${n})`],
  [/^Ver \/ Editar Código del Contrato Solidity \((.+)\)$/, (_m, prof) => `View / Edit Solidity Contract Code (${prof})`],
  [/^Aplicar On-Chain en (.+)$/, (_m, net) => `Apply On-Chain on ${net}`],
  [/^Plataforma \((\d+)\)$/, (_m, n) => `Platform (${n})`],
  [/^Nativa \((.+)\)$/, (_m, sym) => `Native (${sym})`],
  [/^Disponible:\s*(.+)$/, (_m, val) => `Available: ${val}`],
  [/^Saldo:\s*(.+)$/, (_m, val) => `Balance: ${val}`],
  [/^Precio \((.+)\)$/, (_m, sym) => `Price (${sym})`],
  [/^Cantidad \((.+)\)$/, (_m, sym) => `Amount (${sym})`],
  [/^Total \((.+)\)$/, (_m, sym) => `Total (${sym})`],
  [/^Comisión \((\d+(?:\.\d+)?)%\)$/, (_m, pct) => `Fee (${pct}%)`],
  [/^Compilación y auditoría exitosas \((.+)\)$/, (_m, meta) => `Compilation and audit succeeded (${meta})`],
  [/^Auditoría automática: Críticos:$/, () => 'Automatic audit: Critical:'],
  [/^· Altos:$/, () => '· High:'],
  [/^· Medios:$/, () => '· Medium:'],
  [/^· Aprobados:$/, () => '· Passed:'],
  [/^(\d+) órdenes?$/, (_m, n) => `${n} order${n === '1' ? '' : 's'}`],
  [/^Ejecutar (\d+(?:\.\d+)?) (.+)$/, (_m, amt, sym) => `Fill ${amt} ${sym}`],
  [/^Desplegar Nuevo Contrato en (.+)$/, (_m, net) => `Deploy New Contract on ${net}`],
  [/^Contrato Activo$/, () => 'Active Contract'],
  [/^Sin Contrato$/, () => 'No Contract'],
  [/^(.+) · Contrato Activo$/, (_m, prefix) => `${prefix} · Active Contract`],
  [/^(.+) · Sin Contrato$/, (_m, prefix) => `${prefix} · No Contract`],
  [/^Firmando actualización\.\.\.$/, () => 'Signing update...'],
  [/^Desplegando contrato\.\.\.$/, () => 'Deploying contract...'],
  [/^Cancelando\.\.\.$/, () => 'Cancelling...'],
  [/^Verificando\.\.\.$/, () => 'Verifying...'],
  [/^Actualizando\.\.\.$/, () => 'Refreshing...'],
  [/^Cargando\.\.\.$/, () => 'Loading...'],
  [/^Conectando\.\.\.$/, () => 'Connecting...'],
  [/^Enviando\.\.\.$/, () => 'Sending...'],
  [/^Mismo precio detectado: se agregará al nivel existente \(/, () => 'Same price detected: will join the existing level ('],
  [/^Cruce inmediato FIFO: se ejecutará en 1 sola transacción contra$/, () => 'Immediate FIFO match: will execute in 1 single transaction against'],
  [/^Modo solo lectura\. Haz clic en "Editar Código" si deseas personalizar el contrato Solidity antes de compilarlo o desplegarlo\.$/, () => 'Read-only mode. Click "Edit Code" if you want to customize the Solidity contract before compiling or deploying it.'],
  [/^Modo edición activo: cualquier cambio se compilará y desplegará exactamente como aparece abajo\. Se recomienda pulsar "Compilar y Auditar" antes de desplegar\.$/, () => 'Edit mode active: any changes will compile and deploy exactly as shown below. We recommend clicking "Compile & Audit" before deploying.'],
  [/^1\. Comisiones del Exchange Web3 \(Compra y Venta\)$/, () => '1. Web3 Exchange Fees (Buy & Sell)'],
  [/^3\. Crear o Agregar Par de Intercambio$/, () => '3. Create or Add Trading Pair'],
  [/^4\. Pares de Intercambio Configurados \((\d+)\)$/, (_m, n) => `4. Configured Trading Pairs (${n})`],
  [/^Activo Base \(A Comprar \/ Vender\)$/, () => 'Base Asset (Bought / Sold)'],
  [/^Activo Cotización \(Moneda de Precio\)$/, () => 'Quote Asset (Pricing Currency)'],
  [/^Activos en (.+)$/, (_m, net) => `Assets on ${net}`],
  [/^Mis Tokens Disponibles \((\d+)\)$/, (_m, n) => `My Available Tokens (${n})`],
  [/^Retirar (.+)$/, (_m, sym) => `Withdraw ${sym}`],
  [/^(\d+) redes EVM$/, (_m, n) => `${n} EVM networks`],
  [/^Cuenta: (.+)$/, (_m, u) => `Account: ${u}`],
  [/^Sesión vía (.+)$/, (_m, w) => `Signed in via ${w}`],
  [/^No posees tokens ERC-20 disponibles en (.+)\.$/, (_m, net) => `You do not hold any available ERC-20 tokens on ${net}.`],
  [/^Tokens Creados en la Plataforma \((\d+)\)$/, (_m, n) => `Platform Created Tokens (${n})`],
  [/^Quedan (\d+) cupos disponibles para crear nuevos tokens\.$/, (_m, n) => `${n} slots remaining to create new tokens.`],
  [/^(\d+) \/ (\d+) tokens$/, (_m, a, b) => `${a} / ${b} tokens`],
  [/^(\d+)% utilizado$/, (_m, pct) => `${pct}% used`],
  [/^Ir al Exchange: (.+)$/, (_m, pair) => `Go to Exchange: ${pair}`],
  [/^(\d+) par$/, (_m, n) => `${n} pair`],
  [/^(\d+) pares$/, (_m, n) => `${n} pairs`],
];

/**
 * Translates a single Spanish UI string to English while preserving leading/trailing whitespace.
 * Returns null if the text does not need translation (addresses, numbers, code, already English).
 */
function translateEsToEn(raw: string): string | null {
  if (!raw) return null;
  const leadingMatch = raw.match(/^\s*/);
  const trailingMatch = raw.match(/\s*$/);
  const leading = leadingMatch ? leadingMatch[0] : '';
  const trailing = trailingMatch ? trailingMatch[0] : '';
  const core = raw.trim();
  if (!core || core.length < 2) return null;
  // Skip pure numbers, hex addresses, hashes, URLs
  if (/^(0x[0-9a-fA-F]+|https?:\/\/|[0-9.,%$+\-:/()\s]+)$/.test(core)) return null;

  // 1. Exact lookup
  const exact = ES_TO_EN_EXACT[core];
  if (exact) return `${leading}${exact}${trailing}`;

  // 2. Pattern lookup
  for (const [regex, replacer] of ES_TO_EN_PATTERNS) {
    const match = core.match(regex);
    if (match) {
      return `${leading}${replacer(...match)}${trailing}`;
    }
  }

  // 3. Normalized whitespace exact lookup (handles multi-line JSX text nodes)
  const normalized = core.replace(/\s+/g, ' ');
  if (normalized !== core) {
    const exactNorm = ES_TO_EN_EXACT[normalized];
    if (exactNorm) return `${leading}${exactNorm}${trailing}`;
    for (const [regex, replacer] of ES_TO_EN_PATTERNS) {
      const match = normalized.match(regex);
      if (match) {
        return `${leading}${replacer(...match)}${trailing}`;
      }
    }
  }

  return null;
}

const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'CODE', 'PRE', 'TEXTAREA', 'SVG', 'NOSCRIPT']);

function shouldSkipElement(el: Element | null): boolean {
  let curr: Element | null = el;
  while (curr) {
    if (SKIP_TAGS.has(curr.tagName)) return true;
    if (curr.getAttribute('data-no-translate') === 'true') return true;
    curr = curr.parentElement;
  }
  return false;
}

const TRANSLATED_ATTRS = ['placeholder', 'title', 'aria-label'] as const;

export const LanguageProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [lang, setLangState] = useState<AppLanguage>(() => {
    if (typeof window === 'undefined') return 'es';
    try {
      const saved = window.localStorage.getItem(STORAGE_KEY);
      if (saved === 'en' || saved === 'es') return saved;
    } catch {
      // ignore storage errors
    }
    return 'es';
  });

  const setLang = useCallback((next: AppLanguage) => {
    setLangState(next);
    try {
      window.localStorage.setItem(STORAGE_KEY, next);
    } catch {
      // ignore
    }
  }, []);

  const toggleLang = useCallback(() => {
    setLangState((prev) => {
      const next: AppLanguage = prev === 'es' ? 'en' : 'es';
      try {
        window.localStorage.setItem(STORAGE_KEY, next);
      } catch {
        // ignore
      }
      return next;
    });
  }, []);

  // Keep <html lang> and document.title in sync
  useEffect(() => {
    document.documentElement.lang = lang;
    document.title =
      lang === 'en'
        ? 'Bless Bridge and Exchange Web3 — EVM Bridge, Order Book Exchange, ERC-20 Tokens & Smart Contracts'
        : 'Bless Bridge and Exchange Web3 — Puente EVM, Exchange, Tokens ERC-20 y Contratos Inteligentes';
  }, [lang]);

  // Lightweight, lossless DOM bilingual translator (runs only when lang === 'en'; restores exact originals on 'es')
  useEffect(() => {
    const root = document.getElementById('root');
    if (!root) return;

    // Persist WeakMaps on window symbol so originals survive effect re-runs across language switches
    const win = window as unknown as {
      __blessI18nTextOrig?: WeakMap<Text, string>;
      __blessI18nTextWritten?: WeakMap<Text, string>;
      __blessI18nAttrOrig?: WeakMap<Element, Record<string, string>>;
      __blessI18nAttrWritten?: WeakMap<Element, Record<string, string>>;
    };
    const textOrig = (win.__blessI18nTextOrig ||= new WeakMap<Text, string>());
    const textWritten = (win.__blessI18nTextWritten ||= new WeakMap<Text, string>());
    const attrOrig = (win.__blessI18nAttrOrig ||= new WeakMap<Element, Record<string, string>>());
    const attrWritten = (win.__blessI18nAttrWritten ||= new WeakMap<Element, Record<string, string>>());

    const processTextNode = (node: Text, targetLang: AppLanguage) => {
      if (shouldSkipElement(node.parentElement)) return;
      const current = node.nodeValue || '';

      if (targetLang === 'es') {
        const orig = textOrig.get(node);
        const written = textWritten.get(node);
        if (orig !== undefined && current === written) {
          node.nodeValue = orig;
        }
        textWritten.delete(node);
        return;
      }

      // targetLang === 'en'
      const prevWritten = textWritten.get(node);
      if (prevWritten !== undefined && current === prevWritten) return;

      // React updated the node or first visit: record authentic Spanish source
      textOrig.set(node, current);
      const translated = translateEsToEn(current);
      if (translated && translated !== current) {
        textWritten.set(node, translated);
        node.nodeValue = translated;
      } else {
        textWritten.delete(node);
      }
    };

    const processElementAttrs = (el: Element, targetLang: AppLanguage) => {
      if (el.getAttribute('data-no-translate') === 'true') return;
      if (el.tagName === 'SCRIPT' || el.tagName === 'STYLE' || el.tagName === 'SVG') return;

      let origMap = attrOrig.get(el);
      let writtenMap = attrWritten.get(el);

      for (const attr of TRANSLATED_ATTRS) {
        const val = el.getAttribute(attr);
        if (val === null) continue;

        if (targetLang === 'es') {
          if (origMap && origMap[attr] !== undefined && writtenMap && writtenMap[attr] === val) {
            el.setAttribute(attr, origMap[attr]);
          }
          if (writtenMap) delete writtenMap[attr];
          continue;
        }

        if (writtenMap && writtenMap[attr] === val) continue;
        if (!origMap) {
          origMap = {};
          attrOrig.set(el, origMap);
        }
        origMap[attr] = val;
        const translated = translateEsToEn(val);
        if (translated && translated !== val) {
          if (!writtenMap) {
            writtenMap = {};
            attrWritten.set(el, writtenMap);
          }
          writtenMap[attr] = translated;
          el.setAttribute(attr, translated);
        } else if (writtenMap) {
          delete writtenMap[attr];
        }
      }
    };

    const walkSubtree = (rootNode: Node, targetLang: AppLanguage) => {
      if (rootNode.nodeType === Node.TEXT_NODE) {
        processTextNode(rootNode as Text, targetLang);
        return;
      }
      if (rootNode.nodeType === Node.ELEMENT_NODE) {
        processElementAttrs(rootNode as Element, targetLang);
      }
      const walker = document.createTreeWalker(rootNode, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
      let n = walker.nextNode();
      while (n) {
        if (n.nodeType === Node.TEXT_NODE) {
          processTextNode(n as Text, targetLang);
        } else if (n.nodeType === Node.ELEMENT_NODE) {
          processElementAttrs(n as Element, targetLang);
        }
        n = walker.nextNode();
      }
    };

    walkSubtree(root, lang);

    if (lang === 'es') {
      return;
    }

    let scheduled = false;
    const pendingNodes = new Set<Node>();

    const observer = new MutationObserver((mutations) => {
      for (const m of mutations) {
        if (m.type === 'characterData') {
          pendingNodes.add(m.target);
        } else if (m.type === 'childList') {
          m.addedNodes.forEach((added) => pendingNodes.add(added));
        } else if (m.type === 'attributes') {
          pendingNodes.add(m.target);
        }
      }
      if (!scheduled) {
        scheduled = true;
        queueMicrotask(() => {
          scheduled = false;
          observer.disconnect();
          pendingNodes.forEach((node) => {
            if (node.isConnected) {
              walkSubtree(node, 'en');
            }
          });
          pendingNodes.clear();
          observer.observe(root, {
            subtree: true,
            childList: true,
            characterData: true,
            attributes: true,
            attributeFilter: ['placeholder', 'title', 'aria-label'],
          });
        });
      }
    });

    observer.observe(root, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
      attributeFilter: ['placeholder', 'title', 'aria-label'],
    });

    return () => {
      observer.disconnect();
    };
  }, [lang]);

  return (
    <LanguageContext.Provider value={{ lang, setLang, toggleLang }}>
      {children}
    </LanguageContext.Provider>
  );
};
