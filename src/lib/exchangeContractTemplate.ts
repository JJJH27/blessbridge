import { ethers } from 'ethers';
import type { SolidityCompilerProfile } from '../types/blockchain';

/**
 * Deterministic pair identifier matching Solidity:
 * keccak256(abi.encodePacked(baseToken, quoteToken))
 * Native currency is always represented as ethers.ZeroAddress (address(0)).
 */
export function computeExchangePairId(baseTokenAddress: string, quoteTokenAddress: string): string {
  const baseAddr =
    !baseTokenAddress || baseTokenAddress.toUpperCase() === 'NATIVE'
      ? ethers.ZeroAddress
      : ethers.getAddress(baseTokenAddress);
  const quoteAddr =
    !quoteTokenAddress || quoteTokenAddress.toUpperCase() === 'NATIVE'
      ? ethers.ZeroAddress
      : ethers.getAddress(quoteTokenAddress);
  return ethers.solidityPackedKeccak256(['address', 'address'], [baseAddr, quoteAddr]);
}

export const BLESS_EXCHANGE_ABI = [
  'function owner() view returns (address)',
  'function pendingOwner() view returns (address)',
  'function feeRecipient() view returns (address)',
  'function buyFeeBps() view returns (uint16)',
  'function sellFeeBps() view returns (uint16)',
  'function MAX_FEE_BPS() view returns (uint16)',
  'function paused() view returns (bool)',
  'function nextOrderId() view returns (uint256)',
  'function computePairId(address baseToken, address quoteToken) pure returns (bytes32)',
  'function pairs(bytes32 pairId) view returns (address baseToken, address quoteToken, uint8 baseDecimals, uint8 quoteDecimals, bool active, bool exists)',
  'function orders(uint256 orderId) view returns (uint256 id, bytes32 pairId, address maker, bool isBuy, uint256 price, uint256 initialBase, uint256 remainingBase, uint256 remainingQuote, uint256 createdAt, bool active)',
  'function getPairOrderIds(bytes32 pairId) view returns (uint256[])',
  'function getUserOrderIds(address user) view returns (uint256[])',
  'function getOrder(uint256 orderId) view returns (uint256 id, bytes32 pairId, address maker, bool isBuy, uint256 price, uint256 initialBase, uint256 remainingBase, uint256 remainingQuote, uint256 createdAt, bool active)',
  'function calcQuoteAmount(uint256 baseAmount, uint256 price, uint8 baseDecimals, uint8 quoteDecimals) pure returns (uint256)',
  'function configurePair(address baseToken, address quoteToken, uint8 baseDecimals, uint8 quoteDecimals, bool active) returns (bytes32)',
  'function setFees(uint16 newBuyFeeBps, uint16 newSellFeeBps, address newFeeRecipient)',
  'function setPaused(bool value)',
  'function transferOwnership(address newOwner)',
  'function acceptOwnership()',
  'function placeLimitOrder(bytes32 pairId, bool isBuy, uint256 price, uint256 baseAmount) payable returns (uint256)',
  'function placeLimitOrderWithPermit(bytes32 pairId, bool isBuy, uint256 price, uint256 baseAmount, uint256 deadline, uint8 v, bytes32 r, bytes32 s) returns (uint256)',
  'function placeOrderWithMatches(bytes32 pairId, bool isBuy, uint256 price, uint256 baseAmount, uint256[] matchOrderIds) payable returns (uint256)',
  'function fillOrder(uint256 orderId, uint256 fillBaseAmount) payable',
  'function cancelOrder(uint256 orderId)',
  'function escrowedTokenBalances(address token) view returns (uint256)',
  'function onTokenTransfer(address from, uint256 amount, bytes data) returns (bool)',
  'function onTransferReceived(address operator, address from, uint256 amount, bytes data) returns (bytes4)',
  'function tokenFallback(address from, uint256 amount, bytes data)',
  'function userVaults(address user) view returns (address)',
  'function getOrCreateUserVault() returns (address)',
  'function getUserVaultBalance(address user, address token) view returns (uint256)',
  'function withdrawFromUserVault(address token, uint256 amount)',
  'event PairConfigured(bytes32 indexed pairId, address indexed baseToken, address indexed quoteToken, uint8 baseDecimals, uint8 quoteDecimals, bool active)',
  'event FeesUpdated(uint16 buyFeeBps, uint16 sellFeeBps, address indexed feeRecipient)',
  'event PausedStatusChanged(bool paused)',
  'event OrderPlaced(uint256 indexed orderId, bytes32 indexed pairId, address indexed maker, bool isBuy, uint256 price, uint256 baseAmount, uint256 quoteAmount)',
  'event OrderFilled(uint256 indexed orderId, bytes32 indexed pairId, address indexed taker, address maker, bool makerIsBuy, uint256 price, uint256 fillBase, uint256 fillQuote, uint256 remainingBase)',
  'event OrderCancelled(uint256 indexed orderId, bytes32 indexed pairId, address indexed maker, uint256 refundedBase, uint256 refundedQuote)',
  'event UserVaultCreated(address indexed user, address indexed vault)',
  'event VaultTokensWithdrawn(address indexed user, address indexed token, uint256 amount)',
];

/**
 * Generates BlessOrderBookExchange in Solidity 0.5.17 (EVM target Byzantium)
 * for Expanse Network and classic EVM networks. Zero external imports, embedded SafeMath,
 * Personal Deposit Vault + SafeERC20 + ERC-677/1363/223 + EIP-2612 Permit.
 */
function generateExchangeSolidity0517(): string {
  return `// SPDX-License-Identifier: MIT
pragma solidity 0.5.17;

/**
 * @title BlessOrderBookExchange (Solidity 0.5.17 · EVM Byzantium)
 * @notice Exchange Web3 descentralizado de libro de ordenes (CLOB) no custodial.
 * @dev Soporta tokens ERC-20 estandar, tokens sin retorno bool (USDT), tokens con transfer() via Boveda Personal,
 *      callbacks push ERC-677 / ERC-1363 / ERC-223, EIP-2612 permit y moneda nativa.
 *      ReentrancyGuard + CEI + comisiones cobradas solo al ejecutarse el trading en la misma transaccion.
 */
library SafeMath {
    function add(uint256 a, uint256 b) internal pure returns (uint256) {
        uint256 c = a + b;
        require(c >= a, "SafeMath: overflow suma");
        return c;
    }

    function sub(uint256 a, uint256 b) internal pure returns (uint256) {
        require(b <= a, "SafeMath: underflow resta");
        return a - b;
    }

    function mul(uint256 a, uint256 b) internal pure returns (uint256) {
        if (a == 0) return 0;
        uint256 c = a * b;
        require(c / a == b, "SafeMath: overflow multiplicacion");
        return c;
    }

    function div(uint256 a, uint256 b) internal pure returns (uint256) {
        require(b > 0, "SafeMath: division por cero");
        return a / b;
    }
}

/**
 * @title UserDepositVault (Boveda Personal No-Custodial por Usuario)
 * @notice Permite operar cualquier token ERC-20 usando transfer() directo sin depender de transferFrom().
 */
contract UserDepositVault {
    address public exchange;
    address public user;
    uint256 private _locked;

    constructor(address _exchange, address _user) public {
        exchange = _exchange;
        user = _user;
    }

    function sweepToken(address token, address to, uint256 amount) external returns (bool) {
        require(msg.sender == exchange, "Solo el Exchange autorizado");
        require(_locked == 0, "Reentrancy bloqueado");
        _locked = 1;
        (bool ok, bytes memory ret) = token.call(
            abi.encodeWithSelector(0xa9059cbb, to, amount)
        );
        _locked = 0;
        if (!ok) {
            if (ret.length > 0) {
                assembly { revert(add(ret, 32), mload(ret)) }
            }
            revert("Fallo transfer desde boveda personal");
        }
        require(
            ret.length == 0 || (ret.length >= 32 && abi.decode(ret, (uint256)) != 0),
            "Token retorno false en boveda personal"
        );
        return true;
    }
}

contract BlessOrderBookExchange {
    using SafeMath for uint256;

    uint256 public constant PRICE_PRECISION = 10**18;
    uint16 public constant MAX_FEE_BPS = 500; // Tope inmutable: 5.00%
    uint256 public constant MAX_MATCHES_PER_TX = 20;

    address public owner;
    address public pendingOwner;
    address public feeRecipient;
    uint16 public buyFeeBps;
    uint16 public sellFeeBps;
    bool public paused;

    uint256 private _reentrancyStatus = 1;
    uint256 public nextOrderId = 1;

    struct TradingPair {
        address baseToken;   // address(0) = moneda nativa
        address quoteToken;  // address(0) = moneda nativa
        uint8 baseDecimals;
        uint8 quoteDecimals;
        bool active;
        bool exists;
    }

    struct Order {
        uint256 id;
        bytes32 pairId;
        address maker;
        bool isBuy;
        uint256 price;
        uint256 initialBase;
        uint256 remainingBase;
        uint256 remainingQuote;
        uint256 createdAt;
        bool active;
    }

    mapping(bytes32 => TradingPair) public pairs;
    mapping(uint256 => Order) public orders;
    mapping(bytes32 => uint256[]) private _pairOrderIds;
    mapping(address => uint256[]) private _userOrderIds;
    mapping(address => address) public userVaults;
    mapping(address => uint256) public escrowedTokenBalances;

    event OwnershipTransferStarted(address indexed previousOwner, address indexed newOwner);
    event OwnershipTransferred(address indexed previousOwner, address indexed newOwner);
    event PairConfigured(bytes32 indexed pairId, address indexed baseToken, address indexed quoteToken, uint8 baseDecimals, uint8 quoteDecimals, bool active);
    event FeesUpdated(uint16 buyFeeBps, uint16 sellFeeBps, address indexed feeRecipient);
    event PausedStatusChanged(bool paused);
    event OrderPlaced(uint256 indexed orderId, bytes32 indexed pairId, address indexed maker, bool isBuy, uint256 price, uint256 baseAmount, uint256 quoteAmount);
    event OrderFilled(uint256 indexed orderId, bytes32 indexed pairId, address indexed taker, address maker, bool makerIsBuy, uint256 price, uint256 fillBase, uint256 fillQuote, uint256 remainingBase);
    event OrderCancelled(uint256 indexed orderId, bytes32 indexed pairId, address indexed maker, uint256 refundedBase, uint256 refundedQuote);
    event UserVaultCreated(address indexed user, address indexed vault);
    event VaultTokensWithdrawn(address indexed user, address indexed token, uint256 amount);

    modifier onlyOwner() {
        require(msg.sender == owner, "Solo administrador autorizado");
        _;
    }

    modifier nonReentrant() {
        require(_reentrancyStatus == 1, "Reentrancy bloqueado");
        _reentrancyStatus = 2;
        _;
        _reentrancyStatus = 1;
    }

    modifier whenNotPaused() {
        require(!paused, "Exchange pausado temporalmente");
        _;
    }

    constructor(uint16 initialBuyFeeBps, uint16 initialSellFeeBps, address initialFeeRecipient) public {
        require(initialBuyFeeBps <= MAX_FEE_BPS, "Comision compra excede 5%");
        require(initialSellFeeBps <= MAX_FEE_BPS, "Comision venta excede 5%");
        require(initialFeeRecipient != address(0), "Receptor comisiones invalido");

        owner = msg.sender;
        buyFeeBps = initialBuyFeeBps;
        sellFeeBps = initialSellFeeBps;
        feeRecipient = initialFeeRecipient;

        emit OwnershipTransferred(address(0), msg.sender);
        emit FeesUpdated(initialBuyFeeBps, initialSellFeeBps, initialFeeRecipient);
    }

    function() external payable {
        revert("Usa las funciones del Exchange");
    }

    function computePairId(address baseToken, address quoteToken) public pure returns (bytes32) {
        return keccak256(abi.encodePacked(baseToken, quoteToken));
    }

    function calcQuoteAmount(
        uint256 baseAmount,
        uint256 price,
        uint8 baseDecimals,
        uint8 quoteDecimals
    ) public pure returns (uint256) {
        require(baseDecimals <= 18 && quoteDecimals <= 18, "Decimales maximos 18");
        uint256 numerator = baseAmount.mul(price);
        if (quoteDecimals >= baseDecimals) {
            uint256 diff = uint256(quoteDecimals - baseDecimals);
            return numerator.mul(10**diff).div(PRICE_PRECISION);
        } else {
            uint256 diff = uint256(baseDecimals - quoteDecimals);
            return numerator.div(PRICE_PRECISION.mul(10**diff));
        }
    }

    function configurePair(
        address baseToken,
        address quoteToken,
        uint8 baseDecimals,
        uint8 quoteDecimals,
        bool active
    ) external onlyOwner returns (bytes32) {
        require(baseToken != quoteToken, "Activos deben ser distintos");
        require(baseDecimals <= 18 && quoteDecimals <= 18, "Decimales invalidos");

        bytes32 pairId = computePairId(baseToken, quoteToken);
        pairs[pairId] = TradingPair({
            baseToken: baseToken,
            quoteToken: quoteToken,
            baseDecimals: baseDecimals,
            quoteDecimals: quoteDecimals,
            active: active,
            exists: true
        });

        emit PairConfigured(pairId, baseToken, quoteToken, baseDecimals, quoteDecimals, active);
        return pairId;
    }

    function setFees(uint16 newBuyFeeBps, uint16 newSellFeeBps, address newFeeRecipient) external onlyOwner {
        require(newBuyFeeBps <= MAX_FEE_BPS && newSellFeeBps <= MAX_FEE_BPS, "Comision excede 5%");
        require(newFeeRecipient != address(0), "Receptor invalido");
        buyFeeBps = newBuyFeeBps;
        sellFeeBps = newSellFeeBps;
        feeRecipient = newFeeRecipient;
        emit FeesUpdated(newBuyFeeBps, newSellFeeBps, newFeeRecipient);
    }

    function setPaused(bool value) external onlyOwner {
        paused = value;
        emit PausedStatusChanged(value);
    }

    function transferOwnership(address newOwner) external onlyOwner {
        require(newOwner != address(0), "Nuevo propietario invalido");
        pendingOwner = newOwner;
        emit OwnershipTransferStarted(owner, newOwner);
    }

    function acceptOwnership() external {
        require(msg.sender == pendingOwner, "No autorizado");
        address prev = owner;
        owner = pendingOwner;
        pendingOwner = address(0);
        emit OwnershipTransferred(prev, owner);
    }

    // ==================== BOVEDA PERSONAL NO-CUSTODIAL (0% COMISION) ====================

    function getOrCreateUserVault() external nonReentrant returns (address) {
        address existing = userVaults[msg.sender];
        if (existing != address(0)) return existing;
        address vault = address(new UserDepositVault(address(this), msg.sender));
        userVaults[msg.sender] = vault;
        emit UserVaultCreated(msg.sender, vault);
        return vault;
    }

    function getUserVaultBalance(address user, address token) external view returns (uint256) {
        address vault = userVaults[user];
        if (vault == address(0) || token == address(0)) return 0;
        return _safeBalanceOf(token, vault);
    }

    function withdrawFromUserVault(address token, uint256 amount) external nonReentrant {
        require(token != address(0), "Token invalido");
        address vault = userVaults[msg.sender];
        require(vault != address(0), "Sin boveda personal");
        uint256 bal = _safeBalanceOf(token, vault);
        uint256 toWithdraw = (amount == 0 || amount > bal) ? bal : amount;
        require(toWithdraw > 0, "Sin saldo en boveda");
        UserDepositVault(vault).sweepToken(token, msg.sender, toWithdraw);
        emit VaultTokensWithdrawn(msg.sender, token, toWithdraw);
    }

    // ==================== ORDENES DE COMPRA, VENTA Y EJECUCION ====================

    function placeLimitOrder(
        bytes32 pairId,
        bool isBuy,
        uint256 price,
        uint256 baseAmount
    ) external payable nonReentrant whenNotPaused returns (uint256) {
        return _placeLimitOrderInternal(pairId, isBuy, price, baseAmount, msg.value);
    }

    function placeLimitOrderWithPermit(
        bytes32 pairId,
        bool isBuy,
        uint256 price,
        uint256 baseAmount,
        uint256 deadline,
        uint8 v,
        bytes32 r,
        bytes32 s
    ) external nonReentrant whenNotPaused returns (uint256) {
        (address spendToken, uint256 spendAmount) = _resolveOrderSpend(pairId, isBuy, price, baseAmount);
        require(spendToken != address(0) && spendAmount > 0, "Permit solo aplica a tokens ERC-20");
        (bool _ok, ) = spendToken.call(
            abi.encodeWithSelector(0xd505accf, msg.sender, address(this), spendAmount, deadline, v, r, s)
        );
        if (_ok) {}
        return _placeLimitOrderInternal(pairId, isBuy, price, baseAmount, 0);
    }

    function onTokenTransfer(address from, uint256 amount, bytes calldata data)
        external
        nonReentrant
        whenNotPaused
        returns (bool)
    {
        _handleTokenPushCallback(msg.sender, from, amount, data);
        return true;
    }

    function onTransferReceived(address, address from, uint256 amount, bytes calldata data)
        external
        nonReentrant
        whenNotPaused
        returns (bytes4)
    {
        _handleTokenPushCallback(msg.sender, from, amount, data);
        return 0x88a7ca5c;
    }

    function tokenFallback(address from, uint256 amount, bytes calldata data)
        external
        nonReentrant
        whenNotPaused
    {
        _handleTokenPushCallback(msg.sender, from, amount, data);
    }

    function placeOrderWithMatches(
        bytes32 pairId,
        bool isBuy,
        uint256 price,
        uint256 baseAmount,
        uint256[] calldata matchOrderIds
    ) external payable nonReentrant whenNotPaused returns (uint256) {
        TradingPair memory pair = pairs[pairId];
        require(pair.exists && pair.active, "Par de intercambio no habilitado");
        require(price > 0 && baseAmount > 0, "Precio y cantidad invalidos");
        require(matchOrderIds.length <= MAX_MATCHES_PER_TX, "Demasiadas ordenes para cruzar");

        uint256 remainingToFill = baseAmount;
        uint256 nativeRemaining = msg.value;

        for (uint256 i = 0; i < matchOrderIds.length && remainingToFill > 0; i++) {
            Order storage counter = orders[matchOrderIds[i]];
            if (!counter.active || counter.pairId != pairId || counter.isBuy == isBuy || counter.maker == msg.sender) {
                continue;
            }
            if (isBuy && counter.price > price) continue;
            if (!isBuy && counter.price < price) continue;

            uint256 fillBase = remainingToFill < counter.remainingBase ? remainingToFill : counter.remainingBase;
            if (fillBase == 0) continue;

            uint256 fillQuote = fillBase == counter.remainingBase && counter.isBuy
                ? counter.remainingQuote
                : calcQuoteAmount(fillBase, counter.price, pair.baseDecimals, pair.quoteDecimals);
            if (fillQuote == 0) continue;

            nativeRemaining = _executeFillInternal(counter, pair, msg.sender, fillBase, fillQuote, nativeRemaining);
            remainingToFill = remainingToFill.sub(fillBase);
        }

        uint256 createdOrderId = 0;
        if (remainingToFill > 0) {
            (nativeRemaining, createdOrderId) = _placeRestingOrder(
                pairId,
                pair,
                msg.sender,
                isBuy,
                price,
                remainingToFill,
                nativeRemaining
            );
        }

        require(remainingToFill < baseAmount || createdOrderId > 0, "No se ejecuto ni publico la orden");

        if (nativeRemaining > 0) {
            _safeSendNative(msg.sender, nativeRemaining);
        }
        return createdOrderId;
    }

    function fillOrder(uint256 orderId, uint256 fillBaseAmount) external payable nonReentrant whenNotPaused {
        Order storage order = orders[orderId];
        require(order.active && order.remainingBase > 0, "Orden no disponible");
        require(msg.sender != order.maker, "No puedes ejecutar tu propia orden");
        require(fillBaseAmount > 0 && fillBaseAmount <= order.remainingBase, "Cantidad invalida");

        TradingPair memory pair = pairs[order.pairId];
        require(pair.exists && pair.active, "Par deshabilitado");

        uint256 fillQuote = (fillBaseAmount == order.remainingBase && order.isBuy)
            ? order.remainingQuote
            : calcQuoteAmount(fillBaseAmount, order.price, pair.baseDecimals, pair.quoteDecimals);
        require(fillQuote > 0, "Monto de cotizacion invalido");

        uint256 nativeRemaining = _executeFillInternal(order, pair, msg.sender, fillBaseAmount, fillQuote, msg.value);
        if (nativeRemaining > 0) {
            _safeSendNative(msg.sender, nativeRemaining);
        }
    }

    function cancelOrder(uint256 orderId) external nonReentrant {
        Order storage order = orders[orderId];
        require(order.active, "La orden ya no esta activa");
        require(order.maker == msg.sender, "Solo el creador puede cancelar");

        TradingPair memory pair = pairs[order.pairId];
        uint256 refundBase = 0;
        uint256 refundQuote = 0;

        order.active = false;
        if (order.isBuy) {
            refundQuote = order.remainingQuote;
            order.remainingQuote = 0;
            order.remainingBase = 0;
            if (refundQuote > 0) {
                _decreaseEscrow(pair.quoteToken, refundQuote);
                _safePayout(pair.quoteToken, order.maker, refundQuote);
            }
        } else {
            refundBase = order.remainingBase;
            order.remainingBase = 0;
            order.remainingQuote = 0;
            if (refundBase > 0) {
                _decreaseEscrow(pair.baseToken, refundBase);
                _safePayout(pair.baseToken, order.maker, refundBase);
            }
        }

        emit OrderCancelled(orderId, order.pairId, order.maker, refundBase, refundQuote);
    }

    function getPairOrderIds(bytes32 pairId) external view returns (uint256[] memory) {
        return _pairOrderIds[pairId];
    }

    function getUserOrderIds(address user) external view returns (uint256[] memory) {
        return _userOrderIds[user];
    }

    function getOrder(uint256 orderId)
        external
        view
        returns (
            uint256 id,
            bytes32 pairId,
            address maker,
            bool isBuy,
            uint256 price,
            uint256 initialBase,
            uint256 remainingBase,
            uint256 remainingQuote,
            uint256 createdAt,
            bool active
        )
    {
        Order memory o = orders[orderId];
        return (o.id, o.pairId, o.maker, o.isBuy, o.price, o.initialBase, o.remainingBase, o.remainingQuote, o.createdAt, o.active);
    }

    // ==================== LOGICA INTERNA DE ORDENES Y CUSTODIA ====================

    function _resolveOrderSpend(
        bytes32 pairId,
        bool isBuy,
        uint256 price,
        uint256 baseAmount
    ) internal view returns (address, uint256) {
        TradingPair storage pair = pairs[pairId];
        require(pair.exists && pair.active, "Par de intercambio no habilitado");
        require(price > 0 && baseAmount > 0, "Precio y cantidad invalidos");
        if (isBuy) {
            return (pair.quoteToken, calcQuoteAmount(baseAmount, price, pair.baseDecimals, pair.quoteDecimals));
        }
        return (pair.baseToken, baseAmount);
    }

    function _placeLimitOrderInternal(
        bytes32 pairId,
        bool isBuy,
        uint256 price,
        uint256 baseAmount,
        uint256 valueSent
    ) internal returns (uint256) {
        TradingPair memory pair = pairs[pairId];
        require(pair.exists && pair.active, "Par de intercambio no habilitado");
        require(price > 0 && baseAmount > 0, "Precio y cantidad invalidos");

        uint256 quoteAmount = calcQuoteAmount(baseAmount, price, pair.baseDecimals, pair.quoteDecimals);
        require(quoteAmount > 0, "Total de orden demasiado pequeno");

        if (isBuy) {
            uint256 receivedQuote = _collectAsset(pair.quoteToken, msg.sender, quoteAmount, valueSent);
            uint256 effectiveBase = receivedQuote == quoteAmount
                ? baseAmount
                : baseAmount.mul(receivedQuote).div(quoteAmount);
            require(effectiveBase > 0, "Monto efectivo de compra invalido");
            return _createOrder(pairId, msg.sender, true, price, effectiveBase, receivedQuote);
        } else {
            uint256 receivedBase = _collectAsset(pair.baseToken, msg.sender, baseAmount, valueSent);
            uint256 effectiveQuote = receivedBase == baseAmount
                ? quoteAmount
                : calcQuoteAmount(receivedBase, price, pair.baseDecimals, pair.quoteDecimals);
            require(effectiveQuote > 0, "Monto efectivo de venta invalido");
            return _createOrder(pairId, msg.sender, false, price, receivedBase, effectiveQuote);
        }
    }

    function _verifyUnescrowedDeposit(address token, uint256 reportedAmount) internal view returns (uint256) {
        uint256 currentBal = _safeBalanceOf(token, address(this));
        uint256 tracked = escrowedTokenBalances[token];
        require(currentBal > tracked, "Deposito real de token no verificado");
        uint256 actualReceived = currentBal.sub(tracked);
        uint256 credited = actualReceived > reportedAmount ? reportedAmount : actualReceived;
        require(credited > 0, "Monto recibido debe ser mayor a cero");
        return credited;
    }

    function _handleTokenPushCallback(
        address token,
        address from,
        uint256 reportedAmount,
        bytes memory data
    ) internal returns (uint256) {
        require(from != address(0), "Remitente invalido");
        require(data.length >= 128, "Datos de orden incompletos");
        (bytes32 pairId, bool isBuy, uint256 price, uint256 baseAmount) = abi.decode(
            data,
            (bytes32, bool, uint256, uint256)
        );
        TradingPair storage pair = pairs[pairId];
        require(pair.exists && pair.active, "Par de intercambio no habilitado");
        require(price > 0 && baseAmount > 0, "Precio y cantidad invalidos");

        address expectedToken = isBuy ? pair.quoteToken : pair.baseToken;
        require(expectedToken != address(0) && token == expectedToken, "Solo el token oficial del par puede invocar este metodo");

        uint256 credited = _verifyUnescrowedDeposit(token, reportedAmount);
        return _finalizePushOrder(pairId, from, isBuy, price, baseAmount, credited);
    }

    function _finalizePushOrder(
        bytes32 pairId,
        address from,
        bool isBuy,
        uint256 price,
        uint256 baseAmount,
        uint256 credited
    ) internal returns (uint256) {
        TradingPair storage pair = pairs[pairId];
        if (isBuy) {
            uint256 expectedQuote = calcQuoteAmount(baseAmount, price, pair.baseDecimals, pair.quoteDecimals);
            require(expectedQuote > 0, "Total de orden demasiado pequeno");
            uint256 effectiveBase = credited == expectedQuote
                ? baseAmount
                : baseAmount.mul(credited).div(expectedQuote);
            require(effectiveBase > 0, "Monto efectivo de compra invalido");
            return _createOrder(pairId, from, true, price, effectiveBase, credited);
        } else {
            uint256 effectiveQuote = calcQuoteAmount(credited, price, pair.baseDecimals, pair.quoteDecimals);
            require(effectiveQuote > 0, "Monto efectivo de venta invalido");
            return _createOrder(pairId, from, false, price, credited, effectiveQuote);
        }
    }

    function _placeRestingOrder(
        bytes32 pairId,
        TradingPair memory pair,
        address maker,
        bool isBuy,
        uint256 price,
        uint256 remainingToFill,
        uint256 nativeRemaining
    ) internal returns (uint256, uint256) {
        uint256 restingQuote = calcQuoteAmount(remainingToFill, price, pair.baseDecimals, pair.quoteDecimals);
        if (restingQuote == 0) return (nativeRemaining, 0);
        if (isBuy) {
            (uint256 nextNat, uint256 recQuote) = _collectAssetFromRemainingNative(pair.quoteToken, maker, restingQuote, nativeRemaining);
            uint256 effBase = recQuote == restingQuote ? remainingToFill : remainingToFill.mul(recQuote).div(restingQuote);
            require(effBase > 0, "Monto efectivo de compra invalido");
            return (nextNat, _createOrder(pairId, maker, true, price, effBase, recQuote));
        } else {
            (uint256 nextNat, uint256 recBase) = _collectAssetFromRemainingNative(pair.baseToken, maker, remainingToFill, nativeRemaining);
            uint256 effQuote = recBase == remainingToFill ? restingQuote : calcQuoteAmount(recBase, price, pair.baseDecimals, pair.quoteDecimals);
            require(effQuote > 0, "Monto efectivo de venta invalido");
            return (nextNat, _createOrder(pairId, maker, false, price, recBase, effQuote));
        }
    }

    function _createOrder(
        bytes32 pairId,
        address maker,
        bool isBuy,
        uint256 price,
        uint256 baseAmount,
        uint256 quoteAmount
    ) internal returns (uint256) {
        uint256 orderId = nextOrderId;
        nextOrderId = nextOrderId.add(1);

        orders[orderId] = Order({
            id: orderId,
            pairId: pairId,
            maker: maker,
            isBuy: isBuy,
            price: price,
            initialBase: baseAmount,
            remainingBase: baseAmount,
            remainingQuote: quoteAmount,
            createdAt: block.timestamp,
            active: true
        });

        _pairOrderIds[pairId].push(orderId);
        _userOrderIds[maker].push(orderId);

        TradingPair storage p = pairs[pairId];
        if (isBuy && p.quoteToken != address(0)) {
            escrowedTokenBalances[p.quoteToken] = escrowedTokenBalances[p.quoteToken].add(quoteAmount);
        } else if (!isBuy && p.baseToken != address(0)) {
            escrowedTokenBalances[p.baseToken] = escrowedTokenBalances[p.baseToken].add(baseAmount);
        }

        emit OrderPlaced(orderId, pairId, maker, isBuy, price, baseAmount, quoteAmount);
        return orderId;
    }

    function _decreaseEscrow(address token, uint256 amount) internal {
        if (token == address(0) || amount == 0) return;
        uint256 cur = escrowedTokenBalances[token];
        escrowedTokenBalances[token] = cur > amount ? cur.sub(amount) : 0;
    }

    function _executeFillInternal(
        Order storage order,
        TradingPair memory pair,
        address taker,
        uint256 fillBase,
        uint256 fillQuote,
        uint256 nativeRemaining
    ) internal returns (uint256) {
        require(fillBase <= order.remainingBase, "Cantidad excede orden disponible");
        if (order.isBuy) {
            require(fillQuote <= order.remainingQuote, "Cotizacion excede saldo bloqueado");
        }

        order.remainingBase = order.remainingBase.sub(fillBase);
        if (order.isBuy) {
            order.remainingQuote = order.remainingQuote.sub(fillQuote);
            _decreaseEscrow(pair.quoteToken, fillQuote);
        } else {
            order.remainingQuote = calcQuoteAmount(order.remainingBase, order.price, pair.baseDecimals, pair.quoteDecimals);
            _decreaseEscrow(pair.baseToken, fillBase);
        }
        if (order.remainingBase == 0) {
            order.active = false;
        }

        if (order.isBuy) {
            uint256 recBase;
            (nativeRemaining, recBase) = _collectAssetFromRemainingNative(pair.baseToken, taker, fillBase, nativeRemaining);
            _settleFillPayouts(pair, order.maker, taker, recBase, fillQuote);
        } else {
            uint256 recQuote;
            (nativeRemaining, recQuote) = _collectAssetFromRemainingNative(pair.quoteToken, taker, fillQuote, nativeRemaining);
            _settleFillPayouts(pair, taker, order.maker, fillBase, recQuote);
        }

        emit OrderFilled(order.id, order.pairId, taker, order.maker, order.isBuy, order.price, fillBase, fillQuote, order.remainingBase);
        return nativeRemaining;
    }

    function _settleFillPayouts(
        TradingPair memory pair,
        address buyer,
        address seller,
        uint256 settledBase,
        uint256 settledQuote
    ) internal {
        uint256 buyFeeBase = settledBase.mul(uint256(buyFeeBps)).div(10000);
        uint256 sellFeeQuote = settledQuote.mul(uint256(sellFeeBps)).div(10000);
        uint256 buyerNet = settledBase.sub(buyFeeBase);
        uint256 sellerNet = settledQuote.sub(sellFeeQuote);
        if (buyerNet > 0) _safePayout(pair.baseToken, buyer, buyerNet);
        if (buyFeeBase > 0) _safePayout(pair.baseToken, feeRecipient, buyFeeBase);
        if (sellerNet > 0) _safePayout(pair.quoteToken, seller, sellerNet);
        if (sellFeeQuote > 0) _safePayout(pair.quoteToken, feeRecipient, sellFeeQuote);
    }

    // ==================== COLECTOR UNIVERSAL ERC-20 Y NATIVO ====================

    function _collectAsset(address token, address from, uint256 amount, uint256 valueSent) internal returns (uint256) {
        if (token == address(0)) {
            require(valueSent == amount, "Monto de moneda nativa no coincide");
            return amount;
        } else {
            require(valueSent == 0, "No envies moneda nativa para token ERC-20");
            return _collectToken(token, from, amount);
        }
    }

    function _collectAssetFromRemainingNative(
        address token,
        address from,
        uint256 amount,
        uint256 nativeRemaining
    ) internal returns (uint256, uint256) {
        if (token == address(0)) {
            require(nativeRemaining >= amount, "Saldo de moneda nativa insuficiente");
            return (nativeRemaining.sub(amount), amount);
        } else {
            uint256 rec = _collectToken(token, from, amount);
            return (nativeRemaining, rec);
        }
    }

    function _collectToken(address token, address from, uint256 expectedAmount) internal returns (uint256) {
        address vault = userVaults[from];
        if (vault != address(0)) {
            uint256 vaultBal = _safeBalanceOf(token, vault);
            if (vaultBal >= expectedAmount) {
                return _sweepFromUserVault(vault, token, expectedAmount);
            }
        }
        return _safeTransferFromReceived(token, from, expectedAmount);
    }

    function _safeBalanceOf(address token, address account) internal view returns (uint256) {
        (bool ok, bytes memory ret) = token.staticcall(
            abi.encodeWithSelector(0x70a08231, account)
        );
        require(ok && ret.length >= 32, "Fallo lectura balanceOf ERC-20");
        return abi.decode(ret, (uint256));
    }

    function _sweepFromUserVault(address vault, address token, uint256 expectedAmount) internal returns (uint256) {
        uint256 beforeBal = _safeBalanceOf(token, address(this));
        UserDepositVault(vault).sweepToken(token, address(this), expectedAmount);
        uint256 afterBal = _safeBalanceOf(token, address(this));
        require(afterBal > beforeBal, "Transferencia desde boveda invalida");
        uint256 received = afterBal.sub(beforeBal);
        return received > expectedAmount ? expectedAmount : received;
    }

    function _safeTransferFromReceived(address token, address from, uint256 expectedAmount) internal returns (uint256) {
        uint256 beforeBal = _safeBalanceOf(token, address(this));
        (bool ok, bytes memory ret) = token.call(
            abi.encodeWithSelector(0x23b872dd, from, address(this), expectedAmount)
        );
        if (!ok) {
            if (ret.length > 0) {
                assembly { revert(add(ret, 32), mload(ret)) }
            }
            revert("Fallo transferFrom ERC-20 (verifica aprobacion o usa Boveda Personal)");
        }
        require(
            ret.length == 0 || (ret.length >= 32 && abi.decode(ret, (uint256)) != 0),
            "Fallo transferFrom ERC-20 (retorno false)"
        );
        uint256 afterBal = _safeBalanceOf(token, address(this));
        require(afterBal > beforeBal, "Transferencia ERC-20 invalida detectada");
        uint256 received = afterBal.sub(beforeBal);
        return received > expectedAmount ? expectedAmount : received;
    }

    function _safePayout(address token, address to, uint256 amount) internal {
        if (amount == 0) return;
        if (token == address(0)) {
            _safeSendNative(to, amount);
        } else {
            (bool ok, bytes memory ret) = token.call(
                abi.encodeWithSelector(0xa9059cbb, to, amount)
            );
            if (!ok) {
                if (ret.length > 0) {
                    assembly { revert(add(ret, 32), mload(ret)) }
                }
                revert("Fallo transferencia de salida ERC-20");
            }
            require(
                ret.length == 0 || (ret.length >= 32 && abi.decode(ret, (uint256)) != 0),
                "Fallo transferencia de salida ERC-20 (retorno false)"
            );
        }
    }

    function _safeSendNative(address to, uint256 amount) internal {
        (bool ok, ) = address(uint160(to)).call.value(amount)("");
        require(ok, "Fallo envio de moneda nativa");
    }
}
`;
}

/**
 * Generates BlessOrderBookExchange in Solidity ^0.8.20 (Modern EVM)
 * Zero external imports, native overflow protection, Personal Deposit Vault + SafeERC20 + ERC-677/1363/223 + Permit.
 */
function generateExchangeSolidity0820(): string {
  return `// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/**
 * @title BlessOrderBookExchange (Solidity ^0.8.20 · Web3 CLOB No-Custodial)
 * @notice Exchange Web3 descentralizado de libro de ordenes (Compra / Venta) totalmente on-chain.
 * @dev Soporta tokens ERC-20 estandar, tokens sin retorno bool (USDT), tokens con transfer() via Boveda Personal,
 *      callbacks push ERC-677 / ERC-1363 / ERC-223, EIP-2612 permit y moneda nativa.
 *      ReentrancyGuard + CEI + comisiones cobradas solo al ejecutarse el trading en la misma transaccion.
 */
contract UserDepositVault {
    address public exchange;
    address public user;
    uint256 private _locked;

    constructor(address _exchange, address _user) {
        exchange = _exchange;
        user = _user;
    }

    function sweepToken(address token, address to, uint256 amount) external returns (bool) {
        require(msg.sender == exchange, "Solo el Exchange autorizado");
        require(_locked == 0, "Reentrancy bloqueado");
        _locked = 1;
        (bool ok, bytes memory ret) = token.call(
            abi.encodeWithSelector(0xa9059cbb, to, amount)
        );
        _locked = 0;
        if (!ok) {
            if (ret.length > 0) {
                assembly { revert(add(ret, 32), mload(ret)) }
            }
            revert("Fallo transfer desde boveda personal");
        }
        require(
            ret.length == 0 || (ret.length >= 32 && abi.decode(ret, (uint256)) != 0),
            "Token retorno false en boveda personal"
        );
        return true;
    }
}

contract BlessOrderBookExchange {
    uint256 public constant PRICE_PRECISION = 10**18;
    uint16 public constant MAX_FEE_BPS = 500; // Tope inmutable: 5.00%
    uint256 public constant MAX_MATCHES_PER_TX = 20;

    address public owner;
    address public pendingOwner;
    address public feeRecipient;
    uint16 public buyFeeBps;
    uint16 public sellFeeBps;
    bool public paused;

    uint256 private _reentrancyStatus = 1;
    uint256 public nextOrderId = 1;

    struct TradingPair {
        address baseToken;   // address(0) = moneda nativa
        address quoteToken;  // address(0) = moneda nativa
        uint8 baseDecimals;
        uint8 quoteDecimals;
        bool active;
        bool exists;
    }

    struct Order {
        uint256 id;
        bytes32 pairId;
        address maker;
        bool isBuy;
        uint256 price;
        uint256 initialBase;
        uint256 remainingBase;
        uint256 remainingQuote;
        uint256 createdAt;
        bool active;
    }

    mapping(bytes32 => TradingPair) public pairs;
    mapping(uint256 => Order) public orders;
    mapping(bytes32 => uint256[]) private _pairOrderIds;
    mapping(address => uint256[]) private _userOrderIds;
    mapping(address => address) public userVaults;
    mapping(address => uint256) public escrowedTokenBalances;

    event OwnershipTransferStarted(address indexed previousOwner, address indexed newOwner);
    event OwnershipTransferred(address indexed previousOwner, address indexed newOwner);
    event PairConfigured(bytes32 indexed pairId, address indexed baseToken, address indexed quoteToken, uint8 baseDecimals, uint8 quoteDecimals, bool active);
    event FeesUpdated(uint16 buyFeeBps, uint16 sellFeeBps, address indexed feeRecipient);
    event PausedStatusChanged(bool paused);
    event OrderPlaced(uint256 indexed orderId, bytes32 indexed pairId, address indexed maker, bool isBuy, uint256 price, uint256 baseAmount, uint256 quoteAmount);
    event OrderFilled(uint256 indexed orderId, bytes32 indexed pairId, address indexed taker, address maker, bool makerIsBuy, uint256 price, uint256 fillBase, uint256 fillQuote, uint256 remainingBase);
    event OrderCancelled(uint256 indexed orderId, bytes32 indexed pairId, address indexed maker, uint256 refundedBase, uint256 refundedQuote);
    event UserVaultCreated(address indexed user, address indexed vault);
    event VaultTokensWithdrawn(address indexed user, address indexed token, uint256 amount);

    modifier onlyOwner() {
        require(msg.sender == owner, "Solo administrador autorizado");
        _;
    }

    modifier nonReentrant() {
        require(_reentrancyStatus == 1, "Reentrancy bloqueado");
        _reentrancyStatus = 2;
        _;
        _reentrancyStatus = 1;
    }

    modifier whenNotPaused() {
        require(!paused, "Exchange pausado temporalmente");
        _;
    }

    constructor(uint16 initialBuyFeeBps, uint16 initialSellFeeBps, address initialFeeRecipient) {
        require(initialBuyFeeBps <= MAX_FEE_BPS, "Comision compra excede 5%");
        require(initialSellFeeBps <= MAX_FEE_BPS, "Comision venta excede 5%");
        require(initialFeeRecipient != address(0), "Receptor comisiones invalido");

        owner = msg.sender;
        buyFeeBps = initialBuyFeeBps;
        sellFeeBps = initialSellFeeBps;
        feeRecipient = initialFeeRecipient;

        emit OwnershipTransferred(address(0), msg.sender);
        emit FeesUpdated(initialBuyFeeBps, initialSellFeeBps, initialFeeRecipient);
    }

    receive() external payable {
        revert("Usa las funciones del Exchange");
    }

    function computePairId(address baseToken, address quoteToken) public pure returns (bytes32) {
        return keccak256(abi.encodePacked(baseToken, quoteToken));
    }

    function calcQuoteAmount(
        uint256 baseAmount,
        uint256 price,
        uint8 baseDecimals,
        uint8 quoteDecimals
    ) public pure returns (uint256) {
        require(baseDecimals <= 18 && quoteDecimals <= 18, "Decimales maximos 18");
        uint256 numerator = baseAmount * price;
        if (quoteDecimals >= baseDecimals) {
            uint256 diff = uint256(quoteDecimals - baseDecimals);
            return (numerator * (10**diff)) / PRICE_PRECISION;
        } else {
            uint256 diff = uint256(baseDecimals - quoteDecimals);
            return numerator / (PRICE_PRECISION * (10**diff));
        }
    }

    function configurePair(
        address baseToken,
        address quoteToken,
        uint8 baseDecimals,
        uint8 quoteDecimals,
        bool active
    ) external onlyOwner returns (bytes32) {
        require(baseToken != quoteToken, "Activos deben ser distintos");
        require(baseDecimals <= 18 && quoteDecimals <= 18, "Decimales invalidos");

        bytes32 pairId = computePairId(baseToken, quoteToken);
        pairs[pairId] = TradingPair({
            baseToken: baseToken,
            quoteToken: quoteToken,
            baseDecimals: baseDecimals,
            quoteDecimals: quoteDecimals,
            active: active,
            exists: true
        });

        emit PairConfigured(pairId, baseToken, quoteToken, baseDecimals, quoteDecimals, active);
        return pairId;
    }

    function setFees(uint16 newBuyFeeBps, uint16 newSellFeeBps, address newFeeRecipient) external onlyOwner {
        require(newBuyFeeBps <= MAX_FEE_BPS && newSellFeeBps <= MAX_FEE_BPS, "Comision excede 5%");
        require(newFeeRecipient != address(0), "Receptor invalido");
        buyFeeBps = newBuyFeeBps;
        sellFeeBps = newSellFeeBps;
        feeRecipient = newFeeRecipient;
        emit FeesUpdated(newBuyFeeBps, newSellFeeBps, newFeeRecipient);
    }

    function setPaused(bool value) external onlyOwner {
        paused = value;
        emit PausedStatusChanged(value);
    }

    function transferOwnership(address newOwner) external onlyOwner {
        require(newOwner != address(0), "Nuevo propietario invalido");
        pendingOwner = newOwner;
        emit OwnershipTransferStarted(owner, newOwner);
    }

    function acceptOwnership() external {
        require(msg.sender == pendingOwner, "No autorizado");
        address prev = owner;
        owner = pendingOwner;
        pendingOwner = address(0);
        emit OwnershipTransferred(prev, owner);
    }

    // ==================== BOVEDA PERSONAL NO-CUSTODIAL (0% COMISION) ====================

    function getOrCreateUserVault() external nonReentrant returns (address) {
        address existing = userVaults[msg.sender];
        if (existing != address(0)) return existing;
        address vault = address(new UserDepositVault(address(this), msg.sender));
        userVaults[msg.sender] = vault;
        emit UserVaultCreated(msg.sender, vault);
        return vault;
    }

    function getUserVaultBalance(address user, address token) external view returns (uint256) {
        address vault = userVaults[user];
        if (vault == address(0) || token == address(0)) return 0;
        return _safeBalanceOf(token, vault);
    }

    function withdrawFromUserVault(address token, uint256 amount) external nonReentrant {
        require(token != address(0), "Token invalido");
        address vault = userVaults[msg.sender];
        require(vault != address(0), "Sin boveda personal");
        uint256 bal = _safeBalanceOf(token, vault);
        uint256 toWithdraw = (amount == 0 || amount > bal) ? bal : amount;
        require(toWithdraw > 0, "Sin saldo en boveda");
        UserDepositVault(vault).sweepToken(token, msg.sender, toWithdraw);
        emit VaultTokensWithdrawn(msg.sender, token, toWithdraw);
    }

    // ==================== ORDENES DE COMPRA, VENTA Y EJECUCION ====================

    function placeLimitOrder(
        bytes32 pairId,
        bool isBuy,
        uint256 price,
        uint256 baseAmount
    ) external payable nonReentrant whenNotPaused returns (uint256) {
        return _placeLimitOrderInternal(pairId, isBuy, price, baseAmount, msg.value);
    }

    function placeLimitOrderWithPermit(
        bytes32 pairId,
        bool isBuy,
        uint256 price,
        uint256 baseAmount,
        uint256 deadline,
        uint8 v,
        bytes32 r,
        bytes32 s
    ) external nonReentrant whenNotPaused returns (uint256) {
        (address spendToken, uint256 spendAmount) = _resolveOrderSpend(pairId, isBuy, price, baseAmount);
        require(spendToken != address(0) && spendAmount > 0, "Permit solo aplica a tokens ERC-20");
        (bool _ok, ) = spendToken.call(
            abi.encodeWithSelector(0xd505accf, msg.sender, address(this), spendAmount, deadline, v, r, s)
        );
        if (_ok) {}
        return _placeLimitOrderInternal(pairId, isBuy, price, baseAmount, 0);
    }

    function onTokenTransfer(address from, uint256 amount, bytes calldata data)
        external
        nonReentrant
        whenNotPaused
        returns (bool)
    {
        _handleTokenPushCallback(msg.sender, from, amount, data);
        return true;
    }

    function onTransferReceived(address, address from, uint256 amount, bytes calldata data)
        external
        nonReentrant
        whenNotPaused
        returns (bytes4)
    {
        _handleTokenPushCallback(msg.sender, from, amount, data);
        return 0x88a7ca5c;
    }

    function tokenFallback(address from, uint256 amount, bytes calldata data)
        external
        nonReentrant
        whenNotPaused
    {
        _handleTokenPushCallback(msg.sender, from, amount, data);
    }

    function placeOrderWithMatches(
        bytes32 pairId,
        bool isBuy,
        uint256 price,
        uint256 baseAmount,
        uint256[] calldata matchOrderIds
    ) external payable nonReentrant whenNotPaused returns (uint256) {
        TradingPair memory pair = pairs[pairId];
        require(pair.exists && pair.active, "Par de intercambio no habilitado");
        require(price > 0 && baseAmount > 0, "Precio y cantidad invalidos");
        require(matchOrderIds.length <= MAX_MATCHES_PER_TX, "Demasiadas ordenes para cruzar");

        uint256 remainingToFill = baseAmount;
        uint256 nativeRemaining = msg.value;

        for (uint256 i = 0; i < matchOrderIds.length && remainingToFill > 0; i++) {
            Order storage counter = orders[matchOrderIds[i]];
            if (!counter.active || counter.pairId != pairId || counter.isBuy == isBuy || counter.maker == msg.sender) {
                continue;
            }
            if (isBuy && counter.price > price) continue;
            if (!isBuy && counter.price < price) continue;

            uint256 fillBase = remainingToFill < counter.remainingBase ? remainingToFill : counter.remainingBase;
            if (fillBase == 0) continue;

            uint256 fillQuote = fillBase == counter.remainingBase && counter.isBuy
                ? counter.remainingQuote
                : calcQuoteAmount(fillBase, counter.price, pair.baseDecimals, pair.quoteDecimals);
            if (fillQuote == 0) continue;

            nativeRemaining = _executeFillInternal(counter, pair, msg.sender, fillBase, fillQuote, nativeRemaining);
            remainingToFill -= fillBase;
        }

        uint256 createdOrderId = 0;
        if (remainingToFill > 0) {
            (nativeRemaining, createdOrderId) = _placeRestingOrder(
                pairId,
                pair,
                msg.sender,
                isBuy,
                price,
                remainingToFill,
                nativeRemaining
            );
        }

        require(remainingToFill < baseAmount || createdOrderId > 0, "No se ejecuto ni publico la orden");

        if (nativeRemaining > 0) {
            _safeSendNative(msg.sender, nativeRemaining);
        }
        return createdOrderId;
    }

    function fillOrder(uint256 orderId, uint256 fillBaseAmount) external payable nonReentrant whenNotPaused {
        Order storage order = orders[orderId];
        require(order.active && order.remainingBase > 0, "Orden no disponible");
        require(msg.sender != order.maker, "No puedes ejecutar tu propia orden");
        require(fillBaseAmount > 0 && fillBaseAmount <= order.remainingBase, "Cantidad invalida");

        TradingPair memory pair = pairs[order.pairId];
        require(pair.exists && pair.active, "Par deshabilitado");

        uint256 fillQuote = (fillBaseAmount == order.remainingBase && order.isBuy)
            ? order.remainingQuote
            : calcQuoteAmount(fillBaseAmount, order.price, pair.baseDecimals, pair.quoteDecimals);
        require(fillQuote > 0, "Monto de cotizacion invalido");

        uint256 nativeRemaining = _executeFillInternal(order, pair, msg.sender, fillBaseAmount, fillQuote, msg.value);
        if (nativeRemaining > 0) {
            _safeSendNative(msg.sender, nativeRemaining);
        }
    }

    function cancelOrder(uint256 orderId) external nonReentrant {
        Order storage order = orders[orderId];
        require(order.active, "La orden ya no esta activa");
        require(order.maker == msg.sender, "Solo el creador puede cancelar");

        TradingPair memory pair = pairs[order.pairId];
        uint256 refundBase = 0;
        uint256 refundQuote = 0;

        order.active = false;
        if (order.isBuy) {
            refundQuote = order.remainingQuote;
            order.remainingQuote = 0;
            order.remainingBase = 0;
            if (refundQuote > 0) {
                _decreaseEscrow(pair.quoteToken, refundQuote);
                _safePayout(pair.quoteToken, order.maker, refundQuote);
            }
        } else {
            refundBase = order.remainingBase;
            order.remainingBase = 0;
            order.remainingQuote = 0;
            if (refundBase > 0) {
                _decreaseEscrow(pair.baseToken, refundBase);
                _safePayout(pair.baseToken, order.maker, refundBase);
            }
        }

        emit OrderCancelled(orderId, order.pairId, order.maker, refundBase, refundQuote);
    }

    function getPairOrderIds(bytes32 pairId) external view returns (uint256[] memory) {
        return _pairOrderIds[pairId];
    }

    function getUserOrderIds(address user) external view returns (uint256[] memory) {
        return _userOrderIds[user];
    }

    function getOrder(uint256 orderId)
        external
        view
        returns (
            uint256 id,
            bytes32 pairId,
            address maker,
            bool isBuy,
            uint256 price,
            uint256 initialBase,
            uint256 remainingBase,
            uint256 remainingQuote,
            uint256 createdAt,
            bool active
        )
    {
        Order memory o = orders[orderId];
        return (o.id, o.pairId, o.maker, o.isBuy, o.price, o.initialBase, o.remainingBase, o.remainingQuote, o.createdAt, o.active);
    }

    // ==================== LOGICA INTERNA DE ORDENES Y CUSTODIA ====================

    function _resolveOrderSpend(
        bytes32 pairId,
        bool isBuy,
        uint256 price,
        uint256 baseAmount
    ) internal view returns (address, uint256) {
        TradingPair storage pair = pairs[pairId];
        require(pair.exists && pair.active, "Par de intercambio no habilitado");
        require(price > 0 && baseAmount > 0, "Precio y cantidad invalidos");
        if (isBuy) {
            return (pair.quoteToken, calcQuoteAmount(baseAmount, price, pair.baseDecimals, pair.quoteDecimals));
        }
        return (pair.baseToken, baseAmount);
    }

    function _placeLimitOrderInternal(
        bytes32 pairId,
        bool isBuy,
        uint256 price,
        uint256 baseAmount,
        uint256 valueSent
    ) internal returns (uint256) {
        TradingPair memory pair = pairs[pairId];
        require(pair.exists && pair.active, "Par de intercambio no habilitado");
        require(price > 0 && baseAmount > 0, "Precio y cantidad invalidos");

        uint256 quoteAmount = calcQuoteAmount(baseAmount, price, pair.baseDecimals, pair.quoteDecimals);
        require(quoteAmount > 0, "Total de orden demasiado pequeno");

        if (isBuy) {
            uint256 receivedQuote = _collectAsset(pair.quoteToken, msg.sender, quoteAmount, valueSent);
            uint256 effectiveBase = receivedQuote == quoteAmount
                ? baseAmount
                : (baseAmount * receivedQuote) / quoteAmount;
            require(effectiveBase > 0, "Monto efectivo de compra invalido");
            return _createOrder(pairId, msg.sender, true, price, effectiveBase, receivedQuote);
        } else {
            uint256 receivedBase = _collectAsset(pair.baseToken, msg.sender, baseAmount, valueSent);
            uint256 effectiveQuote = receivedBase == baseAmount
                ? quoteAmount
                : calcQuoteAmount(receivedBase, price, pair.baseDecimals, pair.quoteDecimals);
            require(effectiveQuote > 0, "Monto efectivo de venta invalido");
            return _createOrder(pairId, msg.sender, false, price, receivedBase, effectiveQuote);
        }
    }

    function _verifyUnescrowedDeposit(address token, uint256 reportedAmount) internal view returns (uint256) {
        uint256 currentBal = _safeBalanceOf(token, address(this));
        uint256 tracked = escrowedTokenBalances[token];
        require(currentBal > tracked, "Deposito real de token no verificado");
        uint256 actualReceived = currentBal - tracked;
        uint256 credited = actualReceived > reportedAmount ? reportedAmount : actualReceived;
        require(credited > 0, "Monto recibido debe ser mayor a cero");
        return credited;
    }

    function _handleTokenPushCallback(
        address token,
        address from,
        uint256 reportedAmount,
        bytes memory data
    ) internal returns (uint256) {
        require(from != address(0), "Remitente invalido");
        require(data.length >= 128, "Datos de orden incompletos");
        (bytes32 pairId, bool isBuy, uint256 price, uint256 baseAmount) = abi.decode(
            data,
            (bytes32, bool, uint256, uint256)
        );
        TradingPair storage pair = pairs[pairId];
        require(pair.exists && pair.active, "Par de intercambio no habilitado");
        require(price > 0 && baseAmount > 0, "Precio y cantidad invalidos");

        address expectedToken = isBuy ? pair.quoteToken : pair.baseToken;
        require(expectedToken != address(0) && token == expectedToken, "Solo el token oficial del par puede invocar este metodo");

        uint256 credited = _verifyUnescrowedDeposit(token, reportedAmount);
        return _finalizePushOrder(pairId, from, isBuy, price, baseAmount, credited);
    }

    function _finalizePushOrder(
        bytes32 pairId,
        address from,
        bool isBuy,
        uint256 price,
        uint256 baseAmount,
        uint256 credited
    ) internal returns (uint256) {
        TradingPair storage pair = pairs[pairId];
        if (isBuy) {
            uint256 expectedQuote = calcQuoteAmount(baseAmount, price, pair.baseDecimals, pair.quoteDecimals);
            require(expectedQuote > 0, "Total de orden demasiado pequeno");
            uint256 effectiveBase = credited == expectedQuote
                ? baseAmount
                : (baseAmount * credited) / expectedQuote;
            require(effectiveBase > 0, "Monto efectivo de compra invalido");
            return _createOrder(pairId, from, true, price, effectiveBase, credited);
        } else {
            uint256 effectiveQuote = calcQuoteAmount(credited, price, pair.baseDecimals, pair.quoteDecimals);
            require(effectiveQuote > 0, "Monto efectivo de venta invalido");
            return _createOrder(pairId, from, false, price, credited, effectiveQuote);
        }
    }

    function _placeRestingOrder(
        bytes32 pairId,
        TradingPair memory pair,
        address maker,
        bool isBuy,
        uint256 price,
        uint256 remainingToFill,
        uint256 nativeRemaining
    ) internal returns (uint256, uint256) {
        uint256 restingQuote = calcQuoteAmount(remainingToFill, price, pair.baseDecimals, pair.quoteDecimals);
        if (restingQuote == 0) return (nativeRemaining, 0);
        if (isBuy) {
            (uint256 nextNat, uint256 recQuote) = _collectAssetFromRemainingNative(pair.quoteToken, maker, restingQuote, nativeRemaining);
            uint256 effBase = recQuote == restingQuote ? remainingToFill : (remainingToFill * recQuote) / restingQuote;
            require(effBase > 0, "Monto efectivo de compra invalido");
            return (nextNat, _createOrder(pairId, maker, true, price, effBase, recQuote));
        } else {
            (uint256 nextNat, uint256 recBase) = _collectAssetFromRemainingNative(pair.baseToken, maker, remainingToFill, nativeRemaining);
            uint256 effQuote = recBase == remainingToFill ? restingQuote : calcQuoteAmount(recBase, price, pair.baseDecimals, pair.quoteDecimals);
            require(effQuote > 0, "Monto efectivo de venta invalido");
            return (nextNat, _createOrder(pairId, maker, false, price, recBase, effQuote));
        }
    }

    function _createOrder(
        bytes32 pairId,
        address maker,
        bool isBuy,
        uint256 price,
        uint256 baseAmount,
        uint256 quoteAmount
    ) internal returns (uint256) {
        uint256 orderId = nextOrderId++;

        orders[orderId] = Order({
            id: orderId,
            pairId: pairId,
            maker: maker,
            isBuy: isBuy,
            price: price,
            initialBase: baseAmount,
            remainingBase: baseAmount,
            remainingQuote: quoteAmount,
            createdAt: block.timestamp,
            active: true
        });

        _pairOrderIds[pairId].push(orderId);
        _userOrderIds[maker].push(orderId);

        TradingPair storage p = pairs[pairId];
        if (isBuy && p.quoteToken != address(0)) {
            escrowedTokenBalances[p.quoteToken] += quoteAmount;
        } else if (!isBuy && p.baseToken != address(0)) {
            escrowedTokenBalances[p.baseToken] += baseAmount;
        }

        emit OrderPlaced(orderId, pairId, maker, isBuy, price, baseAmount, quoteAmount);
        return orderId;
    }

    function _decreaseEscrow(address token, uint256 amount) internal {
        if (token == address(0) || amount == 0) return;
        uint256 cur = escrowedTokenBalances[token];
        escrowedTokenBalances[token] = cur > amount ? cur - amount : 0;
    }

    function _executeFillInternal(
        Order storage order,
        TradingPair memory pair,
        address taker,
        uint256 fillBase,
        uint256 fillQuote,
        uint256 nativeRemaining
    ) internal returns (uint256) {
        require(fillBase <= order.remainingBase, "Cantidad excede orden disponible");
        if (order.isBuy) {
            require(fillQuote <= order.remainingQuote, "Cotizacion excede saldo bloqueado");
        }

        order.remainingBase -= fillBase;
        if (order.isBuy) {
            order.remainingQuote -= fillQuote;
            _decreaseEscrow(pair.quoteToken, fillQuote);
        } else {
            order.remainingQuote = calcQuoteAmount(order.remainingBase, order.price, pair.baseDecimals, pair.quoteDecimals);
            _decreaseEscrow(pair.baseToken, fillBase);
        }
        if (order.remainingBase == 0) {
            order.active = false;
        }

        if (order.isBuy) {
            uint256 recBase;
            (nativeRemaining, recBase) = _collectAssetFromRemainingNative(pair.baseToken, taker, fillBase, nativeRemaining);
            _settleFillPayouts(pair, order.maker, taker, recBase, fillQuote);
        } else {
            uint256 recQuote;
            (nativeRemaining, recQuote) = _collectAssetFromRemainingNative(pair.quoteToken, taker, fillQuote, nativeRemaining);
            _settleFillPayouts(pair, taker, order.maker, fillBase, recQuote);
        }

        emit OrderFilled(order.id, order.pairId, taker, order.maker, order.isBuy, order.price, fillBase, fillQuote, order.remainingBase);
        return nativeRemaining;
    }

    function _settleFillPayouts(
        TradingPair memory pair,
        address buyer,
        address seller,
        uint256 settledBase,
        uint256 settledQuote
    ) internal {
        uint256 buyFeeBase = (settledBase * uint256(buyFeeBps)) / 10000;
        uint256 sellFeeQuote = (settledQuote * uint256(sellFeeBps)) / 10000;
        uint256 buyerNet = settledBase - buyFeeBase;
        uint256 sellerNet = settledQuote - sellFeeQuote;
        if (buyerNet > 0) _safePayout(pair.baseToken, buyer, buyerNet);
        if (buyFeeBase > 0) _safePayout(pair.baseToken, feeRecipient, buyFeeBase);
        if (sellerNet > 0) _safePayout(pair.quoteToken, seller, sellerNet);
        if (sellFeeQuote > 0) _safePayout(pair.quoteToken, feeRecipient, sellFeeQuote);
    }

    // ==================== COLECTOR UNIVERSAL ERC-20 Y NATIVO ====================

    function _collectAsset(address token, address from, uint256 amount, uint256 valueSent) internal returns (uint256) {
        if (token == address(0)) {
            require(valueSent == amount, "Monto de moneda nativa no coincide");
            return amount;
        } else {
            require(valueSent == 0, "No envies moneda nativa para token ERC-20");
            return _collectToken(token, from, amount);
        }
    }

    function _collectAssetFromRemainingNative(
        address token,
        address from,
        uint256 amount,
        uint256 nativeRemaining
    ) internal returns (uint256, uint256) {
        if (token == address(0)) {
            require(nativeRemaining >= amount, "Saldo de moneda nativa insuficiente");
            return (nativeRemaining - amount, amount);
        } else {
            uint256 rec = _collectToken(token, from, amount);
            return (nativeRemaining, rec);
        }
    }

    function _collectToken(address token, address from, uint256 expectedAmount) internal returns (uint256) {
        address vault = userVaults[from];
        if (vault != address(0)) {
            uint256 vaultBal = _safeBalanceOf(token, vault);
            if (vaultBal >= expectedAmount) {
                return _sweepFromUserVault(vault, token, expectedAmount);
            }
        }
        return _safeTransferFromReceived(token, from, expectedAmount);
    }

    function _safeBalanceOf(address token, address account) internal view returns (uint256) {
        (bool ok, bytes memory ret) = token.staticcall(
            abi.encodeWithSelector(0x70a08231, account)
        );
        require(ok && ret.length >= 32, "Fallo lectura balanceOf ERC-20");
        return abi.decode(ret, (uint256));
    }

    function _sweepFromUserVault(address vault, address token, uint256 expectedAmount) internal returns (uint256) {
        uint256 beforeBal = _safeBalanceOf(token, address(this));
        UserDepositVault(vault).sweepToken(token, address(this), expectedAmount);
        uint256 afterBal = _safeBalanceOf(token, address(this));
        require(afterBal > beforeBal, "Transferencia desde boveda invalida");
        uint256 received = afterBal - beforeBal;
        return received > expectedAmount ? expectedAmount : received;
    }

    function _safeTransferFromReceived(address token, address from, uint256 expectedAmount) internal returns (uint256) {
        uint256 beforeBal = _safeBalanceOf(token, address(this));
        (bool ok, bytes memory ret) = token.call(
            abi.encodeWithSelector(0x23b872dd, from, address(this), expectedAmount)
        );
        if (!ok) {
            if (ret.length > 0) {
                assembly { revert(add(ret, 32), mload(ret)) }
            }
            revert("Fallo transferFrom ERC-20 (verifica aprobacion o usa Boveda Personal)");
        }
        require(
            ret.length == 0 || (ret.length >= 32 && abi.decode(ret, (uint256)) != 0),
            "Fallo transferFrom ERC-20 (retorno false)"
        );
        uint256 afterBal = _safeBalanceOf(token, address(this));
        require(afterBal > beforeBal, "Transferencia ERC-20 invalida detectada");
        uint256 received = afterBal - beforeBal;
        return received > expectedAmount ? expectedAmount : received;
    }

    function _safePayout(address token, address to, uint256 amount) internal {
        if (amount == 0) return;
        if (token == address(0)) {
            _safeSendNative(to, amount);
        } else {
            (bool ok, bytes memory ret) = token.call(
                abi.encodeWithSelector(0xa9059cbb, to, amount)
            );
            if (!ok) {
                if (ret.length > 0) {
                    assembly { revert(add(ret, 32), mload(ret)) }
                }
                revert("Fallo transferencia de salida ERC-20");
            }
            require(
                ret.length == 0 || (ret.length >= 32 && abi.decode(ret, (uint256)) != 0),
                "Fallo transferencia de salida ERC-20 (retorno false)"
            );
        }
    }

    function _safeSendNative(address to, uint256 amount) internal {
        (bool ok, ) = payable(to).call{value: amount}("");
        require(ok, "Fallo envio de moneda nativa");
    }
}
`;
}

export function generateBlessOrderBookExchangeSolidity(
  profile: SolidityCompilerProfile = '0.8.20-modern'
): string {
  if (profile === '0.5.17-byzantium') {
    return generateExchangeSolidity0517();
  }
  return generateExchangeSolidity0820();
}
