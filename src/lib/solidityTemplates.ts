import type { CustomErc20Config, SolidityCompilerProfile } from '../types/blockchain';

function sanitizeIdentifier(raw: string, fallback: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9]/g, '');
  if (!cleaned) return fallback;
  return /^[0-9]/.test(cleaned) ? `T${cleaned}` : cleaned;
}

function escapeSolidityString(str: string): string {
  return str.replace(/[\r\n]+/g, ' ').replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

/**
 * Generates a 100% self-contained, dependency-free Solidity 0.5.17 ERC-20 contract
 * specifically engineered for EVM target "byzantium" (Expanse Network & legacy/classic EVM chains).
 * Includes embedded SafeMath, IERC20 interface, ReentrancyGuard, allowance race-condition
 * mitigation (increaseAllowance / decreaseAllowance), zero-address & self-transfer guards,
 * and accidental ERC-20 token recovery.
 */
function generateCustomErc20Solidity0517Byzantium(config: CustomErc20Config): string {
  const contractName = sanitizeIdentifier(config.name || config.symbol, 'CustomERC20Byzantium');
  const safeName = escapeSolidityString(config.name || 'Bless Token');
  const safeSymbol = escapeSolidityString((config.symbol || 'TKN').toUpperCase());
  const safeLogoUri = escapeSolidityString((config.logoUri || '').trim());
  const safeProjectUri = escapeSolidityString((config.projectUrl || '').trim());
  const safeTelegramUri = escapeSolidityString((config.telegramUrl || '').trim());
  const safeDiscordUri = escapeSolidityString((config.discordUrl || '').trim());
  const safeXUri = escapeSolidityString((config.xUrl || '').trim());
  const decimals = Math.max(0, Math.min(18, Number(config.decimals) || 18));
  const initialSupplyInt = String(config.initialSupply || '1000000').replace(/[^0-9]/g, '') || '1000000';
  const maxSupplyInt = String(config.maxSupply || initialSupplyInt).replace(/[^0-9]/g, '') || initialSupplyInt;
  const maxTxInt = String(config.maxTxAmount || initialSupplyInt).replace(/[^0-9]/g, '') || initialSupplyInt;
  const taxBps = Math.max(0, Math.min(1000, Number(config.taxBps) || 0));
  const configuredChainId = Math.max(1, Number(config.chainId) || 2);
  const needsOwner =
    config.ownable ||
    config.mintable ||
    config.pausable ||
    config.taxable ||
    config.antiWhale ||
    config.blacklistable ||
    config.snapshot;

  const lines: string[] = [
    '// SPDX-License-Identifier: MIT',
    'pragma solidity 0.5.17;',
    '',
    '/**',
    ` * @title ${safeName} (${safeSymbol}) — Estándar ERC-20 Independiente`,
    ' * @notice Compilador: Solidity 0.5.17 | EVM Target: Byzantium (Compatible Expanse Network y EVM).',
    ' * @dev Contrato 100% autónomo sin OpenZeppelin ni dependencias externas. Incluye SafeMath,',
    ' *      protección anti-reentrancy, mitigación de allowance race-condition y validaciones de seguridad.',
    ' */',
    '',
    'library SafeMath {',
    '    function add(uint256 a, uint256 b) internal pure returns (uint256) {',
    '        uint256 c = a + b;',
    '        require(c >= a, "SafeMath: desbordamiento en suma");',
    '        return c;',
    '    }',
    '',
    '    function sub(uint256 a, uint256 b) internal pure returns (uint256) {',
    '        require(b <= a, "SafeMath: monto supera el saldo disponible");',
    '        uint256 c = a - b;',
    '        return c;',
    '    }',
    '',
    '    function mul(uint256 a, uint256 b) internal pure returns (uint256) {',
    '        if (a == 0) {',
    '            return 0;',
    '        }',
    '        uint256 c = a * b;',
    '        require(c / a == b, "SafeMath: desbordamiento en multiplicacion");',
    '        return c;',
    '    }',
    '',
    '    function div(uint256 a, uint256 b) internal pure returns (uint256) {',
    '        require(b > 0, "SafeMath: division por cero");',
    '        uint256 c = a / b;',
    '        return c;',
    '    }',
    '}',
    '',
    'interface IERC20 {',
    '    function totalSupply() external view returns (uint256);',
    '    function balanceOf(address account) external view returns (uint256);',
    '    function allowance(address tokenOwner, address spender) external view returns (uint256);',
    '    function transfer(address to, uint256 amount) external returns (bool);',
    '    function approve(address spender, uint256 amount) external returns (bool);',
    '    function transferFrom(address from, address to, uint256 amount) external returns (bool);',
    '    event Transfer(address indexed from, address indexed to, uint256 value);',
    '    event Approval(address indexed owner, address indexed spender, uint256 value);',
    '}',
    '',
    `contract ${contractName} is IERC20 {`,
    '    using SafeMath for uint256;',
    '',
    `    string public constant name = "${safeName}";`,
    `    string public constant symbol = "${safeSymbol}";`,
    ...(safeLogoUri ? [`    string public constant tokenURI = "${safeLogoUri}";`] : []),
    ...(safeProjectUri ? [`    string public constant projectURI = "${safeProjectUri}";`] : []),
    ...(safeTelegramUri ? [`    string public constant telegramURI = "${safeTelegramUri}";`] : []),
    ...(safeDiscordUri ? [`    string public constant discordURI = "${safeDiscordUri}";`] : []),
    ...(safeXUri ? [`    string public constant xURI = "${safeXUri}";`] : []),
    `    uint8 public constant decimals = ${decimals};`,
    '',
    '    uint256 private _totalSupply;',
    '    mapping(address => uint256) private _balances;',
    '    mapping(address => mapping(address => uint256)) private _allowances;',
    '',
    '    uint256 private constant _NOT_ENTERED = 1;',
    '    uint256 private constant _ENTERED = 2;',
    '    uint256 private _reentrancyStatus;',
    '',
    '    modifier nonReentrant() {',
    '        require(_reentrancyStatus != _ENTERED, "ReentrancyGuard: llamada reentrante bloqueada");',
    '        _reentrancyStatus = _ENTERED;',
    '        _;',
    '        _reentrancyStatus = _NOT_ENTERED;',
    '    }',
  ];

  if (needsOwner) {
    lines.push(
      '',
      '    address public owner;',
      '    event OwnershipTransferred(address indexed previousOwner, address indexed newOwner);',
      '    modifier onlyOwner() {',
      '        require(msg.sender == owner, "ControlAcceso: solo el propietario");',
      '        _;',
      '    }'
    );
  }

  if (config.capped) {
    lines.push('', '    uint256 public maxSupply;');
  }

  if (config.pausable) {
    lines.push(
      '',
      '    bool public paused;',
      '    event Paused(address account);',
      '    event Unpaused(address account);',
      '    modifier whenNotPaused() {',
      '        require(!paused, "Pausable: transferencias en pausa");',
      '        _;',
      '    }'
    );
  }

  if (config.blacklistable) {
    lines.push(
      '',
      '    mapping(address => bool) public isBlacklisted;',
      '    event BlacklistUpdated(address indexed account, bool status);'
    );
  }

  if (config.taxable) {
    lines.push(
      '',
      `    uint256 public taxBps = ${taxBps};`,
      '    uint256 public constant MAX_TAX_BPS = 1000;',
      '    address public taxTreasury;',
      '    mapping(address => bool) public isTaxExempt;',
      '    event TaxConfigUpdated(uint256 newTaxBps, address indexed newTreasury);'
    );
  }

  if (config.antiWhale) {
    lines.push(
      '',
      '    uint256 public maxTxAmount;',
      '    mapping(address => bool) public isLimitExempt;',
      '    event MaxTxAmountUpdated(uint256 newMaxTxAmount);'
    );
  }

  if (config.permit) {
    lines.push(
      '',
      `    uint256 public constant configuredChainId = ${configuredChainId};`,
      '    mapping(address => uint256) public nonces;',
      '    bytes32 public DOMAIN_SEPARATOR;',
      '    bytes32 public constant PERMIT_TYPEHASH = keccak256("Permit(address owner,address spender,uint256 value,uint256 nonce,uint256 deadline)");'
    );
  }

  if (config.snapshot) {
    lines.push(
      '',
      '    uint256 public currentSnapshotId;',
      '    mapping(uint256 => mapping(address => uint256)) private _snapshotBalances;',
      '    mapping(uint256 => mapping(address => bool)) private _snapshotRecorded;',
      '    mapping(uint256 => uint256) public snapshotTotalSupply;',
      '    event SnapshotCreated(uint256 indexed id);'
    );
  }

  lines.push('');
  const constructorArgs = config.taxable ? 'address _treasury' : '';
  lines.push(`    constructor(${constructorArgs}) public {`);
  lines.push('        _reentrancyStatus = _NOT_ENTERED;');
  lines.push(`        uint256 unitScale = 10 ** uint256(decimals);`);
  if (needsOwner) {
    lines.push('        owner = msg.sender;');
    lines.push('        emit OwnershipTransferred(address(0), msg.sender);');
  }
  if (config.capped) {
    lines.push(`        maxSupply = uint256(${maxSupplyInt}).mul(unitScale);`);
  }
  if (config.taxable) {
    lines.push('        taxTreasury = _treasury == address(0) ? msg.sender : _treasury;');
    lines.push('        isTaxExempt[msg.sender] = true;');
    lines.push('        isTaxExempt[taxTreasury] = true;');
  }
  if (config.antiWhale) {
    lines.push(`        maxTxAmount = uint256(${maxTxInt}).mul(unitScale);`);
    lines.push('        isLimitExempt[msg.sender] = true;');
  }
  if (config.permit) {
    lines.push(
      '        DOMAIN_SEPARATOR = keccak256(abi.encode(',
      '            keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),',
      '            keccak256(bytes(name)),',
      '            keccak256(bytes("1")),',
      '            configuredChainId,',
      '            address(this)',
      '        ));'
    );
  }
  lines.push(`        uint256 initial = uint256(${initialSupplyInt}).mul(unitScale);`);
  if (config.capped) {
    lines.push('        require(initial <= maxSupply, "ERC20: suministro inicial supera el tope maximo");');
  }
  lines.push('        _mint(msg.sender, initial);');
  lines.push('    }');

  lines.push(
    '',
    '    function totalSupply() public view returns (uint256) {',
    '        return _totalSupply;',
    '    }',
    '',
    '    function balanceOf(address account) public view returns (uint256) {',
    '        return _balances[account];',
    '    }',
    '',
    '    function allowance(address tokenOwner, address spender) public view returns (uint256) {',
    '        return _allowances[tokenOwner][spender];',
    '    }',
    '',
    '    function transfer(address to, uint256 amount) public nonReentrant returns (bool) {',
    '        _transfer(msg.sender, to, amount);',
    '        return true;',
    '    }',
    '',
    '    function approve(address spender, uint256 amount) public nonReentrant returns (bool) {',
    '        _approve(msg.sender, spender, amount);',
    '        return true;',
    '    }',
    '',
    '    function increaseAllowance(address spender, uint256 addedValue) public nonReentrant returns (bool) {',
    '        _approve(msg.sender, spender, _allowances[msg.sender][spender].add(addedValue));',
    '        return true;',
    '    }',
    '',
    '    function decreaseAllowance(address spender, uint256 subtractedValue) public nonReentrant returns (bool) {',
    '        _approve(msg.sender, spender, _allowances[msg.sender][spender].sub(subtractedValue));',
    '        return true;',
    '    }',
    '',
    '    function transferFrom(address from, address to, uint256 amount) public nonReentrant returns (bool) {',
    '        uint256 allowed = _allowances[from][msg.sender];',
    '        require(allowed >= amount, "ERC20: allowance insuficiente");',
    '        if (allowed != uint256(-1)) {',
    '            _approve(from, msg.sender, allowed.sub(amount));',
    '        }',
    '        _transfer(from, to, amount);',
    '        return true;',
    '    }',
    '',
    '    function transferAndCall(address to, uint256 amount, bytes calldata data) external nonReentrant returns (bool) {',
    '        _transfer(msg.sender, to, amount);',
    '        uint256 codeSize;',
    '        assembly { codeSize := extcodesize(to) }',
    '        if (codeSize > 0) {',
    '            (bool ok, bytes memory ret) = to.call(',
    '                abi.encodeWithSelector(0xa4c0ed36, msg.sender, amount, data)',
    '            );',
    '            if (!ok) {',
    '                if (ret.length > 0) {',
    '                    assembly { revert(add(ret, 32), mload(ret)) }',
    '                }',
    '                revert("ERC677: callback onTokenTransfer rechazado");',
    '            }',
    '            require(',
    '                ret.length == 0 || (ret.length >= 32 && abi.decode(ret, (uint256)) != 0),',
    '                "ERC677: onTokenTransfer retorno false"',
    '            );',
    '        }',
    '        return true;',
    '    }',
    '',
    '    function _approve(address tokenOwner, address spender, uint256 amount) internal {',
    '        require(tokenOwner != address(0), "ERC20: approve desde direccion cero");',
    '        require(spender != address(0), "ERC20: approve hacia direccion cero");',
    '        _allowances[tokenOwner][spender] = amount;',
    '        emit Approval(tokenOwner, spender, amount);',
    '    }'
  );

  lines.push(
    '',
    `    function _transfer(address from, address to, uint256 amount) internal${config.pausable ? ' whenNotPaused' : ''} {`,
    '        require(from != address(0) && to != address(0), "ERC20: direccion cero no permitida");',
    '        require(to != address(this), "ERC20: no transferir al propio contrato");',
    '        require(_balances[from] >= amount, "ERC20: saldo insuficiente");'
  );
  if (config.blacklistable) {
    lines.push('        require(!isBlacklisted[from] && !isBlacklisted[to], "Seguridad: cuenta restringida");');
  }
  if (config.antiWhale) {
    lines.push(
      '        if (!isLimitExempt[from] && !isLimitExempt[to]) {',
      '            require(amount <= maxTxAmount, "Seguridad: monto excede el limite anti-ballena");',
      '        }'
    );
  }
  if (config.snapshot) {
    lines.push('        _recordSnapshotBalance(from);');
    lines.push('        _recordSnapshotBalance(to);');
  }

  if (config.taxable) {
    lines.push(
      '        uint256 feeAmount = 0;',
      '        if (taxBps > 0 && !isTaxExempt[from] && !isTaxExempt[to]) {',
      '            feeAmount = amount.mul(taxBps).div(10000);',
      '        }',
      '        uint256 netAmount = amount.sub(feeAmount);',
      '        _balances[from] = _balances[from].sub(amount);',
      '        _balances[to] = _balances[to].add(netAmount);',
      '        emit Transfer(from, to, netAmount);',
      '        if (feeAmount > 0) {',
      '            _balances[taxTreasury] = _balances[taxTreasury].add(feeAmount);',
      '            emit Transfer(from, taxTreasury, feeAmount);',
      '        }'
    );
  } else {
    lines.push(
      '        _balances[from] = _balances[from].sub(amount);',
      '        _balances[to] = _balances[to].add(amount);',
      '        emit Transfer(from, to, amount);'
    );
  }
  lines.push('    }');

  lines.push(
    '',
    '    function _mint(address to, uint256 amount) internal {',
    '        require(to != address(0), "ERC20: mint a direccion cero");'
  );
  if (config.capped) {
    lines.push('        require(_totalSupply.add(amount) <= maxSupply, "ERC20: se supera el suministro maximo");');
  }
  if (config.snapshot) {
    lines.push('        _recordSnapshotBalance(to);');
  }
  lines.push(
    '        _totalSupply = _totalSupply.add(amount);',
    '        _balances[to] = _balances[to].add(amount);',
    '        emit Transfer(address(0), to, amount);',
    '    }'
  );

  if (config.mintable) {
    lines.push(
      '',
      '    function mint(address to, uint256 amount) external onlyOwner nonReentrant {',
      '        _mint(to, amount);',
      '    }'
    );
  }

  if (config.burnable) {
    lines.push(
      '',
      `    function burn(uint256 amount) external nonReentrant${config.pausable ? ' whenNotPaused' : ''} {`,
      '        require(_balances[msg.sender] >= amount, "ERC20: saldo insuficiente para quemar");'
    );
    if (config.snapshot) {
      lines.push('        _recordSnapshotBalance(msg.sender);');
    }
    lines.push(
      '        _balances[msg.sender] = _balances[msg.sender].sub(amount);',
      '        _totalSupply = _totalSupply.sub(amount);',
      '        emit Transfer(msg.sender, address(0), amount);',
      '    }'
    );
  }

  if (config.pausable) {
    lines.push(
      '',
      '    function pause() external onlyOwner {',
      '        paused = true;',
      '        emit Paused(msg.sender);',
      '    }',
      '',
      '    function unpause() external onlyOwner {',
      '        paused = false;',
      '        emit Unpaused(msg.sender);',
      '    }'
    );
  }

  if (config.blacklistable) {
    lines.push(
      '',
      '    function setBlacklist(address account, bool status) external onlyOwner {',
      '        require(account != address(0), "Seguridad: direccion invalida");',
      '        isBlacklisted[account] = status;',
      '        emit BlacklistUpdated(account, status);',
      '    }'
    );
  }

  if (config.taxable) {
    lines.push(
      '',
      '    function setTaxConfig(uint256 newTaxBps, address newTreasury) external onlyOwner {',
      '        require(newTaxBps <= MAX_TAX_BPS, "Seguridad: comision supera el tope de 10%");',
      '        require(newTreasury != address(0), "Seguridad: tesoreria invalida");',
      '        taxBps = newTaxBps;',
      '        taxTreasury = newTreasury;',
      '        emit TaxConfigUpdated(newTaxBps, newTreasury);',
      '    }'
    );
  }

  if (config.antiWhale) {
    lines.push(
      '',
      '    function setMaxTxAmount(uint256 newLimit) external onlyOwner {',
      '        require(newLimit > 0, "Seguridad: el limite debe ser mayor a cero");',
      '        maxTxAmount = newLimit;',
      '        emit MaxTxAmountUpdated(newLimit);',
      '    }'
    );
  }

  if (config.snapshot) {
    lines.push(
      '',
      '    function createSnapshot() external onlyOwner returns (uint256) {',
      '        currentSnapshotId = currentSnapshotId.add(1);',
      '        snapshotTotalSupply[currentSnapshotId] = _totalSupply;',
      '        emit SnapshotCreated(currentSnapshotId);',
      '        return currentSnapshotId;',
      '    }',
      '',
      '    function _recordSnapshotBalance(address account) internal {',
      '        uint256 id = currentSnapshotId;',
      '        if (id > 0 && !_snapshotRecorded[id][account]) {',
      '            _snapshotBalances[id][account] = _balances[account];',
      '            _snapshotRecorded[id][account] = true;',
      '        }',
      '    }',
      '',
      '    function balanceOfAt(address account, uint256 snapshotId) external view returns (uint256) {',
      '        require(snapshotId > 0 && snapshotId <= currentSnapshotId, "Snapshot inexistente");',
      '        return _snapshotRecorded[snapshotId][account] ? _snapshotBalances[snapshotId][account] : _balances[account];',
      '    }'
    );
  }

  if (config.permit) {
    lines.push(
      '',
      '    function permit(address tokenOwner, address spender, uint256 value, uint256 deadline, uint8 v, bytes32 r, bytes32 s) external nonReentrant {',
      '        require(deadline >= block.timestamp, "Permit: firma expirada");',
      '        require(spender != address(0), "Permit: spender invalido");',
      '        uint256 currentNonce = nonces[tokenOwner];',
      '        nonces[tokenOwner] = currentNonce.add(1);',
      '        bytes32 digest = keccak256(abi.encodePacked(',
      '            "\\x19\\x01",',
      '            DOMAIN_SEPARATOR,',
      '            keccak256(abi.encode(PERMIT_TYPEHASH, tokenOwner, spender, value, currentNonce, deadline))',
      '        ));',
      '        address recovered = ecrecover(digest, v, r, s);',
      '        require(recovered != address(0) && recovered == tokenOwner, "Permit: firma EIP-2612 invalida");',
      '        _approve(tokenOwner, spender, value);',
      '    }'
    );
  }

  if (needsOwner) {
    lines.push(
      '',
      '    function recoverAccidentalERC20(address tokenAddress, uint256 tokenAmount) external onlyOwner nonReentrant {',
      '        require(tokenAddress != address(0) && tokenAddress != address(this), "Seguridad: token invalido");',
      '        require(IERC20(tokenAddress).transfer(owner, tokenAmount), "Seguridad: recuperacion fallida");',
      '    }',
      '',
      '    function transferOwnership(address newOwner) external onlyOwner {',
      '        require(newOwner != address(0), "ControlAcceso: nuevo propietario invalido");',
      '        emit OwnershipTransferred(owner, newOwner);',
      '        owner = newOwner;',
      '    }',
      '',
      '    function renounceOwnership() external onlyOwner {',
      '        emit OwnershipTransferred(owner, address(0));',
      '        owner = address(0);',
      '    }'
    );
  }

  lines.push('}');
  return lines.join('\n');
}

export function generateCustomErc20Solidity(config: CustomErc20Config): string {
  if (config.solidityProfile === '0.5.17-byzantium') {
    return generateCustomErc20Solidity0517Byzantium(config);
  }
  const contractName = sanitizeIdentifier(config.name || config.symbol, 'CustomERC20');
  const safeName = escapeSolidityString(config.name || 'Bless Token');
  const safeSymbol = escapeSolidityString((config.symbol || 'TKN').toUpperCase());
  const safeLogoUri = escapeSolidityString((config.logoUri || '').trim());
  const safeProjectUri = escapeSolidityString((config.projectUrl || '').trim());
  const safeTelegramUri = escapeSolidityString((config.telegramUrl || '').trim());
  const safeDiscordUri = escapeSolidityString((config.discordUrl || '').trim());
  const safeXUri = escapeSolidityString((config.xUrl || '').trim());
  const decimals = Math.max(0, Math.min(18, Number(config.decimals) || 18));
  const initialSupplyInt = String(config.initialSupply || '1000000').replace(/[^0-9]/g, '') || '1000000';
  const maxSupplyInt = String(config.maxSupply || initialSupplyInt).replace(/[^0-9]/g, '') || initialSupplyInt;
  const maxTxInt = String(config.maxTxAmount || initialSupplyInt).replace(/[^0-9]/g, '') || initialSupplyInt;
  const taxBps = Math.max(0, Math.min(1000, Number(config.taxBps) || 0));
  const needsOwner =
    config.ownable ||
    config.mintable ||
    config.pausable ||
    config.taxable ||
    config.antiWhale ||
    config.blacklistable ||
    config.snapshot;

  const lines: string[] = [
    '// SPDX-License-Identifier: MIT',
    'pragma solidity ^0.8.20;',
    '',
    `/// @title ${safeName} (${safeSymbol})`,
    '/// @notice Contrato ERC-20 configurable generado y compilado en tiempo real con Bless Bridge.',
    `contract ${contractName} {`,
    `    string public constant name = "${safeName}";`,
    `    string public constant symbol = "${safeSymbol}";`,
    ...(safeLogoUri ? [`    string public constant tokenURI = "${safeLogoUri}";`] : []),
    ...(safeProjectUri ? [`    string public constant projectURI = "${safeProjectUri}";`] : []),
    ...(safeTelegramUri ? [`    string public constant telegramURI = "${safeTelegramUri}";`] : []),
    ...(safeDiscordUri ? [`    string public constant discordURI = "${safeDiscordUri}";`] : []),
    ...(safeXUri ? [`    string public constant xURI = "${safeXUri}";`] : []),
    `    uint8 public constant decimals = ${decimals};`,
    '    uint256 public totalSupply;',
    '',
    '    mapping(address => uint256) public balanceOf;',
    '    mapping(address => mapping(address => uint256)) public allowance;',
    '',
    '    uint256 private constant _NOT_ENTERED = 1;',
    '    uint256 private constant _ENTERED = 2;',
    '    uint256 private _reentrancyStatus = _NOT_ENTERED;',
    '',
    '    event Transfer(address indexed from, address indexed to, uint256 value);',
    '    event Approval(address indexed owner, address indexed spender, uint256 value);',
    '',
    '    modifier nonReentrant() {',
    '        require(_reentrancyStatus != _ENTERED, "ReentrancyGuard: llamada reentrante bloqueada");',
    '        _reentrancyStatus = _ENTERED;',
    '        _;',
    '        _reentrancyStatus = _NOT_ENTERED;',
    '    }',
  ];

  if (needsOwner) {
    lines.push(
      '',
      '    address public owner;',
      '    event OwnershipTransferred(address indexed previousOwner, address indexed newOwner);',
      '    modifier onlyOwner() {',
      '        require(msg.sender == owner, "Solo el propietario puede ejecutar esta accion");',
      '        _;',
      '    }'
    );
  }

  if (config.capped) {
    lines.push('', `    uint256 public immutable maxSupply = ${maxSupplyInt} * (10 ** uint256(decimals));`);
  }

  if (config.pausable) {
    lines.push(
      '',
      '    bool public paused;',
      '    event Paused(address account);',
      '    event Unpaused(address account);',
      '    modifier whenNotPaused() {',
      '        require(!paused, "Transferencias pausadas temporalmente");',
      '        _;',
      '    }'
    );
  }

  if (config.blacklistable) {
    lines.push(
      '',
      '    mapping(address => bool) public isBlacklisted;',
      '    event BlacklistUpdated(address indexed account, bool status);'
    );
  }

  if (config.taxable) {
    lines.push(
      '',
      `    uint256 public taxBps = ${taxBps};`,
      '    uint256 public constant MAX_TAX_BPS = 1000;',
      '    address public taxTreasury;',
      '    mapping(address => bool) public isTaxExempt;',
      '    event TaxConfigUpdated(uint256 newTaxBps, address indexed newTreasury);'
    );
  }

  if (config.antiWhale) {
    lines.push(
      '',
      `    uint256 public maxTxAmount = ${maxTxInt} * (10 ** uint256(decimals));`,
      '    mapping(address => bool) public isLimitExempt;',
      '    event MaxTxAmountUpdated(uint256 newMaxTxAmount);'
    );
  }

  if (config.permit) {
    lines.push(
      '',
      '    mapping(address => uint256) public nonces;',
      '    bytes32 public immutable DOMAIN_SEPARATOR;',
      '    bytes32 public constant PERMIT_TYPEHASH = keccak256("Permit(address owner,address spender,uint256 value,uint256 nonce,uint256 deadline)");'
    );
  }

  if (config.snapshot) {
    lines.push(
      '',
      '    uint256 public currentSnapshotId;',
      '    mapping(uint256 => mapping(address => uint256)) private _snapshotBalances;',
      '    mapping(uint256 => mapping(address => bool)) private _snapshotRecorded;',
      '    mapping(uint256 => uint256) public snapshotTotalSupply;',
      '    event SnapshotCreated(uint256 indexed id);'
    );
  }

  lines.push('');
  const constructorArgs = config.taxable ? 'address _treasury' : '';
  lines.push(`    constructor(${constructorArgs}) {`);
  if (needsOwner) {
    lines.push('        owner = msg.sender;');
    lines.push('        emit OwnershipTransferred(address(0), msg.sender);');
  }
  if (config.taxable) {
    lines.push('        taxTreasury = _treasury == address(0) ? msg.sender : _treasury;');
    lines.push('        isTaxExempt[msg.sender] = true;');
    lines.push('        isTaxExempt[taxTreasury] = true;');
  }
  if (config.antiWhale) {
    lines.push('        isLimitExempt[msg.sender] = true;');
  }
  if (config.permit) {
    lines.push(
      '        DOMAIN_SEPARATOR = keccak256(abi.encode(',
      '            keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),',
      '            keccak256(bytes(name)),',
      '            keccak256(bytes("1")),',
      '            block.chainid,',
      '            address(this)',
      '        ));'
    );
  }
  lines.push(`        uint256 initial = ${initialSupplyInt} * (10 ** uint256(decimals));`);
  if (config.capped) {
    lines.push('        require(initial <= maxSupply, "El suministro inicial supera el tope maximo");');
  }
  lines.push('        _mint(msg.sender, initial);');
  lines.push('    }');

  lines.push(
    '',
    '    function transfer(address to, uint256 amount) external nonReentrant returns (bool) {',
    '        _transfer(msg.sender, to, amount);',
    '        return true;',
    '    }',
    '',
    '    function approve(address spender, uint256 amount) external nonReentrant returns (bool) {',
    '        require(spender != address(0), "Spender invalido");',
    '        allowance[msg.sender][spender] = amount;',
    '        emit Approval(msg.sender, spender, amount);',
    '        return true;',
    '    }',
    '',
    '    function increaseAllowance(address spender, uint256 addedValue) external nonReentrant returns (bool) {',
    '        require(spender != address(0), "Spender invalido");',
    '        uint256 nextAllowance = allowance[msg.sender][spender] + addedValue;',
    '        allowance[msg.sender][spender] = nextAllowance;',
    '        emit Approval(msg.sender, spender, nextAllowance);',
    '        return true;',
    '    }',
    '',
    '    function decreaseAllowance(address spender, uint256 subtractedValue) external nonReentrant returns (bool) {',
    '        require(spender != address(0), "Spender invalido");',
    '        uint256 currentAllowance = allowance[msg.sender][spender];',
    '        require(currentAllowance >= subtractedValue, "Allowance insuficiente");',
    '        uint256 nextAllowance = currentAllowance - subtractedValue;',
    '        allowance[msg.sender][spender] = nextAllowance;',
    '        emit Approval(msg.sender, spender, nextAllowance);',
    '        return true;',
    '    }',
    '',
    '    function transferFrom(address from, address to, uint256 amount) external nonReentrant returns (bool) {',
    '        uint256 allowed = allowance[from][msg.sender];',
    '        require(allowed >= amount, "Allowance insuficiente");',
    '        if (allowed != type(uint256).max) {',
    '            allowance[from][msg.sender] = allowed - amount;',
    '            emit Approval(from, msg.sender, allowance[from][msg.sender]);',
    '        }',
    '        _transfer(from, to, amount);',
    '        return true;',
    '    }',
    '',
    '    function transferAndCall(address to, uint256 amount, bytes calldata data) external nonReentrant returns (bool) {',
    '        _transfer(msg.sender, to, amount);',
    '        uint256 codeSize;',
    '        assembly { codeSize := extcodesize(to) }',
    '        if (codeSize > 0) {',
    '            (bool ok, bytes memory ret) = to.call(',
    '                abi.encodeWithSelector(0xa4c0ed36, msg.sender, amount, data)',
    '            );',
    '            if (!ok) {',
    '                if (ret.length > 0) {',
    '                    assembly { revert(add(ret, 32), mload(ret)) }',
    '                }',
    '                revert("ERC677: callback onTokenTransfer rechazado");',
    '            }',
    '            require(',
    '                ret.length == 0 || (ret.length >= 32 && abi.decode(ret, (uint256)) != 0),',
    '                "ERC677: onTokenTransfer retorno false"',
    '            );',
    '        }',
    '        return true;',
    '    }'
  );

  lines.push(
    '',
    `    function _transfer(address from, address to, uint256 amount) internal${config.pausable ? ' whenNotPaused' : ''} {`,
    '        require(from != address(0) && to != address(0), "Direccion cero no permitida");',
    '        require(balanceOf[from] >= amount, "Saldo insuficiente");'
  );
  if (config.blacklistable) {
    lines.push('        require(!isBlacklisted[from] && !isBlacklisted[to], "Cuenta restringida");');
  }
  if (config.antiWhale) {
    lines.push(
      '        if (!isLimitExempt[from] && !isLimitExempt[to]) {',
      '            require(amount <= maxTxAmount, "Monto excede el limite anti-ballena");',
      '        }'
    );
  }
  if (config.snapshot) {
    lines.push('        _recordSnapshotBalance(from);');
    lines.push('        _recordSnapshotBalance(to);');
  }

  if (config.taxable) {
    lines.push(
      '        uint256 feeAmount = 0;',
      '        if (taxBps > 0 && !isTaxExempt[from] && !isTaxExempt[to]) {',
      '            feeAmount = (amount * taxBps) / 10000;',
      '        }',
      '        uint256 netAmount = amount - feeAmount;',
      '        balanceOf[from] -= amount;',
      '        balanceOf[to] += netAmount;',
      '        emit Transfer(from, to, netAmount);',
      '        if (feeAmount > 0) {',
      '            balanceOf[taxTreasury] += feeAmount;',
      '            emit Transfer(from, taxTreasury, feeAmount);',
      '        }'
    );
  } else {
    lines.push(
      '        balanceOf[from] -= amount;',
      '        balanceOf[to] += amount;',
      '        emit Transfer(from, to, amount);'
    );
  }
  lines.push('    }');

  lines.push(
    '',
    '    function _mint(address to, uint256 amount) internal {',
    '        require(to != address(0), "Direccion destino invalida");'
  );
  if (config.capped) {
    lines.push('        require(totalSupply + amount <= maxSupply, "Se supera el suministro maximo");');
  }
  if (config.snapshot) {
    lines.push('        _recordSnapshotBalance(to);');
  }
  lines.push(
    '        totalSupply += amount;',
    '        balanceOf[to] += amount;',
    '        emit Transfer(address(0), to, amount);',
    '    }'
  );

  if (config.mintable) {
    lines.push(
      '',
      '    function mint(address to, uint256 amount) external onlyOwner {',
      '        _mint(to, amount);',
      '    }'
    );
  }

  if (config.burnable) {
    lines.push(
      '',
      `    function burn(uint256 amount) external${config.pausable ? ' whenNotPaused' : ''} {`,
      '        require(balanceOf[msg.sender] >= amount, "Saldo insuficiente para quemar");'
    );
    if (config.snapshot) {
      lines.push('        _recordSnapshotBalance(msg.sender);');
    }
    lines.push(
      '        balanceOf[msg.sender] -= amount;',
      '        totalSupply -= amount;',
      '        emit Transfer(msg.sender, address(0), amount);',
      '    }'
    );
  }

  if (config.pausable) {
    lines.push(
      '',
      '    function pause() external onlyOwner {',
      '        paused = true;',
      '        emit Paused(msg.sender);',
      '    }',
      '',
      '    function unpause() external onlyOwner {',
      '        paused = false;',
      '        emit Unpaused(msg.sender);',
      '    }'
    );
  }

  if (config.blacklistable) {
    lines.push(
      '',
      '    function setBlacklist(address account, bool status) external onlyOwner {',
      '        require(account != address(0), "Direccion invalida");',
      '        isBlacklisted[account] = status;',
      '        emit BlacklistUpdated(account, status);',
      '    }'
    );
  }

  if (config.taxable) {
    lines.push(
      '',
      '    function setTaxConfig(uint256 newTaxBps, address newTreasury) external onlyOwner {',
      '        require(newTaxBps <= MAX_TAX_BPS, "Comision supera el tope de 10%");',
      '        require(newTreasury != address(0), "Tesoreria invalida");',
      '        taxBps = newTaxBps;',
      '        taxTreasury = newTreasury;',
      '        emit TaxConfigUpdated(newTaxBps, newTreasury);',
      '    }'
    );
  }

  if (config.antiWhale) {
    lines.push(
      '',
      '    function setMaxTxAmount(uint256 newLimit) external onlyOwner {',
      '        require(newLimit > 0, "El limite debe ser mayor a cero");',
      '        maxTxAmount = newLimit;',
      '        emit MaxTxAmountUpdated(newLimit);',
      '    }'
    );
  }

  if (config.snapshot) {
    lines.push(
      '',
      '    function createSnapshot() external onlyOwner returns (uint256) {',
      '        currentSnapshotId += 1;',
      '        snapshotTotalSupply[currentSnapshotId] = totalSupply;',
      '        emit SnapshotCreated(currentSnapshotId);',
      '        return currentSnapshotId;',
      '    }',
      '',
      '    function _recordSnapshotBalance(address account) internal {',
      '        uint256 id = currentSnapshotId;',
      '        if (id > 0 && !_snapshotRecorded[id][account]) {',
      '            _snapshotBalances[id][account] = balanceOf[account];',
      '            _snapshotRecorded[id][account] = true;',
      '        }',
      '    }',
      '',
      '    function balanceOfAt(address account, uint256 snapshotId) external view returns (uint256) {',
      '        require(snapshotId > 0 && snapshotId <= currentSnapshotId, "Snapshot inexistente");',
      '        return _snapshotRecorded[snapshotId][account] ? _snapshotBalances[snapshotId][account] : balanceOf[account];',
      '    }'
    );
  }

  if (config.permit) {
    lines.push(
      '',
      '    function permit(address tokenOwner, address spender, uint256 value, uint256 deadline, uint8 v, bytes32 r, bytes32 s) external {',
      '        require(deadline >= block.timestamp, "Firma Permit expirada");',
      '        require(spender != address(0), "Spender invalido");',
      '        bytes32 digest = keccak256(abi.encodePacked(',
      '            "\\x19\\x01",',
      '            DOMAIN_SEPARATOR,',
      '            keccak256(abi.encode(PERMIT_TYPEHASH, tokenOwner, spender, value, nonces[tokenOwner]++, deadline))',
      '        ));',
      '        address recovered = ecrecover(digest, v, r, s);',
      '        require(recovered != address(0) && recovered == tokenOwner, "Firma EIP-2612 invalida");',
      '        allowance[tokenOwner][spender] = value;',
      '        emit Approval(tokenOwner, spender, value);',
      '    }'
    );
  }

  if (needsOwner) {
    lines.push(
      '',
      '    function transferOwnership(address newOwner) external onlyOwner {',
      '        require(newOwner != address(0), "Nuevo propietario invalido");',
      '        emit OwnershipTransferred(owner, newOwner);',
      '        owner = newOwner;',
      '    }',
      '',
      '    function renounceOwnership() external onlyOwner {',
      '        emit OwnershipTransferred(owner, address(0));',
      '        owner = address(0);',
      '    }'
    );
  }

  lines.push('}');
  return lines.join('\n');
}

function generateWrappedTokenSolidity0517Byzantium(params: {
  originSymbol: string;
  originName: string;
  decimals: number;
  originChainId: number;
  originTokenAddress: string;
  wrappedChainId?: number;
}): string {
  const cleanSym = sanitizeIdentifier(params.originSymbol.toUpperCase(), 'TKN');
  const contractName = `Wrapped${cleanSym}`;
  const wrappedName = escapeSolidityString(`Wrapped ${params.originName}`);
  const wrappedSymbol = escapeSolidityString(`w${params.originSymbol.toUpperCase()}`);
  const decimals = Math.max(0, Math.min(18, Number(params.decimals) || 18));
  const originAddrLiteral =
    params.originTokenAddress && /^0x[a-fA-F0-9]{40}$/.test(params.originTokenAddress)
      ? params.originTokenAddress
      : '0x0000000000000000000000000000000000000000';
  const wrappedChainIdLiteral = Math.max(1, Number(params.wrappedChainId) || 2);

  return `// SPDX-License-Identifier: MIT
pragma solidity 0.5.17;

/**
 * @title ${wrappedName} (${wrappedSymbol}) — Token Wrapped 1:1 Bless Bridge
 * @notice Compilador: Solidity 0.5.17 | EVM Target: Byzantium | Estándar ERC-20 Independiente
 * @dev Contrato 100% autónomo sin OpenZeppelin ni dependencias externas. Incluye SafeMath,
 *      protección anti-reentrancy, circuito de pausa de emergencia y respaldo 1:1 verificable.
 */

library SafeMath {
    function add(uint256 a, uint256 b) internal pure returns (uint256) {
        uint256 c = a + b;
        require(c >= a, "SafeMath: desbordamiento en suma");
        return c;
    }

    function sub(uint256 a, uint256 b) internal pure returns (uint256) {
        require(b <= a, "SafeMath: saldo o allowance insuficiente");
        uint256 c = a - b;
        return c;
    }
}

interface IERC20 {
    function totalSupply() external view returns (uint256);
    function balanceOf(address account) external view returns (uint256);
    function allowance(address tokenOwner, address spender) external view returns (uint256);
    function transfer(address to, uint256 amount) external returns (bool);
    function approve(address spender, uint256 amount) external returns (bool);
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
    event Transfer(address indexed from, address indexed to, uint256 value);
    event Approval(address indexed owner, address indexed spender, uint256 value);
}

contract ${contractName} is IERC20 {
    using SafeMath for uint256;

    string public constant name = "${wrappedName}";
    string public constant symbol = "${wrappedSymbol}";
    uint8 public constant decimals = ${decimals};

    bool public constant isWrappedBridgeToken = true;
    uint256 public originChainId = ${params.originChainId};
    uint256 public wrappedChainId = ${wrappedChainIdLiteral};
    address public originTokenAddress = ${originAddrLiteral};
    address public deployer;
    address public bridgeCustodian;
    bool public paused;

    uint256 private _totalSupply;
    mapping(address => uint256) private _balances;
    mapping(address => mapping(address => uint256)) private _allowances;
    mapping(bytes32 => bool) public processedOriginTx;

    uint256 private constant _NOT_ENTERED = 1;
    uint256 private constant _ENTERED = 2;
    uint256 private _reentrancyStatus;

    event WrappedMinted(address indexed recipient, uint256 amount, bytes32 indexed originLockTxHash);
    event UnwrapRequested(address indexed burner, uint256 amount, address indexed originRecipient, uint256 originChainId);
    event CustodianUpdated(address indexed previousCustodian, address indexed newCustodian);
    event Paused(address indexed account);
    event Unpaused(address indexed account);

    modifier onlyBridge() {
        require(
            msg.sender == bridgeCustodian || msg.sender == deployer,
            "Solo el custodio del puente puede ejecutar esta accion"
        );
        _;
    }

    modifier whenNotPaused() {
        require(!paused, "Transferencias en pausa por seguridad");
        _;
    }

    modifier nonReentrant() {
        require(_reentrancyStatus != _ENTERED, "ReentrancyGuard: llamada reentrante bloqueada");
        _reentrancyStatus = _ENTERED;
        _;
        _reentrancyStatus = _NOT_ENTERED;
    }

    constructor(
        address initialRecipient,
        uint256 initialLockedAmount,
        bytes32 originLockTxHash,
        address systemBridgeCustodian
    ) public {
        require(initialRecipient != address(0), "Destinatario invalido");
        _reentrancyStatus = _NOT_ENTERED;
        deployer = msg.sender;
        bridgeCustodian = systemBridgeCustodian != address(0) ? systemBridgeCustodian : msg.sender;
        emit CustodianUpdated(address(0), bridgeCustodian);
        if (initialLockedAmount > 0) {
            processedOriginTx[originLockTxHash] = true;
            _totalSupply = initialLockedAmount;
            _balances[initialRecipient] = initialLockedAmount;
            emit Transfer(address(0), initialRecipient, initialLockedAmount);
            emit WrappedMinted(initialRecipient, initialLockedAmount, originLockTxHash);
        }
    }

    function totalSupply() public view returns (uint256) {
        return _totalSupply;
    }

    function balanceOf(address account) public view returns (uint256) {
        return _balances[account];
    }

    function allowance(address tokenOwner, address spender) public view returns (uint256) {
        return _allowances[tokenOwner][spender];
    }

    function mintWrapped(address recipient, uint256 amount, bytes32 originLockTxHash) external onlyBridge nonReentrant whenNotPaused {
        require(recipient != address(0), "Destinatario invalido");
        require(amount > 0, "Monto invalido");
        require(!processedOriginTx[originLockTxHash], "Transaccion de origen ya procesada");
        processedOriginTx[originLockTxHash] = true;
        _totalSupply = _totalSupply.add(amount);
        _balances[recipient] = _balances[recipient].add(amount);
        emit Transfer(address(0), recipient, amount);
        emit WrappedMinted(recipient, amount, originLockTxHash);
    }

    function claimMintWithBridgeSignature(
        address recipient,
        uint256 amount,
        bytes32 originLockTxHash,
        uint8 v,
        bytes32 r,
        bytes32 s
    ) external nonReentrant whenNotPaused {
        require(recipient != address(0), "Destinatario invalido");
        require(amount > 0, "Monto invalido");
        require(!processedOriginTx[originLockTxHash], "Transaccion de origen ya procesada");
        bytes32 messageHash = keccak256(
            abi.encodePacked(
                "TERRABRIDGE_MINT_V1",
                wrappedChainId,
                address(this),
                recipient,
                amount,
                originLockTxHash
            )
        );
        bytes32 ethSignedHash = keccak256(
            abi.encodePacked("\\x19Ethereum Signed Message:\\n32", messageHash)
        );
        address recovered = ecrecover(ethSignedHash, v, r, s);
        require(
            recovered != address(0) && recovered == bridgeCustodian,
            "Firma del puente invalida"
        );
        processedOriginTx[originLockTxHash] = true;
        _totalSupply = _totalSupply.add(amount);
        _balances[recipient] = _balances[recipient].add(amount);
        emit Transfer(address(0), recipient, amount);
        emit WrappedMinted(recipient, amount, originLockTxHash);
    }

    function burnForUnwrap(uint256 amount, address originRecipient) external nonReentrant whenNotPaused {
        require(originRecipient != address(0), "Destinatario en cadena origen invalido");
        require(_balances[msg.sender] >= amount && amount > 0, "Saldo wrapped insuficiente");
        _balances[msg.sender] = _balances[msg.sender].sub(amount);
        _totalSupply = _totalSupply.sub(amount);
        emit Transfer(msg.sender, address(0), amount);
        emit UnwrapRequested(msg.sender, amount, originRecipient, originChainId);
    }

    function transfer(address to, uint256 amount) public nonReentrant whenNotPaused returns (bool) {
        _transfer(msg.sender, to, amount);
        return true;
    }

    function approve(address spender, uint256 amount) public nonReentrant whenNotPaused returns (bool) {
        _approve(msg.sender, spender, amount);
        return true;
    }

    function increaseAllowance(address spender, uint256 addedValue) public nonReentrant whenNotPaused returns (bool) {
        _approve(msg.sender, spender, _allowances[msg.sender][spender].add(addedValue));
        return true;
    }

    function decreaseAllowance(address spender, uint256 subtractedValue) public nonReentrant whenNotPaused returns (bool) {
        _approve(msg.sender, spender, _allowances[msg.sender][spender].sub(subtractedValue));
        return true;
    }

    function transferFrom(address from, address to, uint256 amount) public nonReentrant whenNotPaused returns (bool) {
        uint256 allowed = _allowances[from][msg.sender];
        require(allowed >= amount, "Allowance insuficiente");
        if (allowed != uint256(-1)) {
            _approve(from, msg.sender, allowed.sub(amount));
        }
        _transfer(from, to, amount);
        return true;
    }

    function transferAndCall(address to, uint256 amount, bytes calldata data) external nonReentrant whenNotPaused returns (bool) {
        _transfer(msg.sender, to, amount);
        uint256 codeSize;
        assembly { codeSize := extcodesize(to) }
        if (codeSize > 0) {
            (bool ok, bytes memory ret) = to.call(
                abi.encodeWithSelector(0xa4c0ed36, msg.sender, amount, data)
            );
            if (!ok) {
                if (ret.length > 0) {
                    assembly { revert(add(ret, 32), mload(ret)) }
                }
                revert("ERC677: callback onTokenTransfer rechazado");
            }
            require(
                ret.length == 0 || (ret.length >= 32 && abi.decode(ret, (uint256)) != 0),
                "ERC677: onTokenTransfer retorno false"
            );
        }
        return true;
    }

    function transferCustodian(address newCustodian) external onlyBridge {
        require(newCustodian != address(0), "Custodio invalido");
        emit CustodianUpdated(bridgeCustodian, newCustodian);
        bridgeCustodian = newCustodian;
    }

    function pause() external onlyBridge {
        paused = true;
        emit Paused(msg.sender);
    }

    function unpause() external onlyBridge {
        paused = false;
        emit Unpaused(msg.sender);
    }

    function _approve(address tokenOwner, address spender, uint256 amount) internal {
        require(tokenOwner != address(0), "Approve desde direccion cero");
        require(spender != address(0), "Spender invalido");
        _allowances[tokenOwner][spender] = amount;
        emit Approval(tokenOwner, spender, amount);
    }

    function _transfer(address from, address to, uint256 amount) internal {
        require(from != address(0) && to != address(0), "Direccion cero no permitida");
        require(to != address(this), "No transferir al propio contrato");
        require(_balances[from] >= amount, "Saldo insuficiente");
        _balances[from] = _balances[from].sub(amount);
        _balances[to] = _balances[to].add(amount);
        emit Transfer(from, to, amount);
    }
}
`;
}

export function generateWrappedTokenSolidity(params: {
  originSymbol: string;
  originName: string;
  decimals: number;
  originChainId: number;
  originTokenAddress: string;
  solidityProfile?: SolidityCompilerProfile;
  wrappedChainId?: number;
}): string {
  if (params.solidityProfile === '0.5.17-byzantium') {
    return generateWrappedTokenSolidity0517Byzantium(params);
  }
  const cleanSym = sanitizeIdentifier(params.originSymbol.toUpperCase(), 'TKN');
  const contractName = `Wrapped${cleanSym}`;
  const wrappedName = escapeSolidityString(`Wrapped ${params.originName}`);
  const wrappedSymbol = escapeSolidityString(`w${params.originSymbol.toUpperCase()}`);
  const decimals = Math.max(0, Math.min(18, Number(params.decimals) || 18));
  const originAddrLiteral =
    params.originTokenAddress && /^0x[a-fA-F0-9]{40}$/.test(params.originTokenAddress)
      ? params.originTokenAddress
      : '0x0000000000000000000000000000000000000000';

  return `// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/// @title ${wrappedName} (${wrappedSymbol}) — Token Wrapped 1:1 Bless Bridge
/// @notice Representacion respaldada 1:1 del activo original en cadena origen (Chain ID ${params.originChainId}).
contract ${contractName} {
    string public constant name = "${wrappedName}";
    string public constant symbol = "${wrappedSymbol}";
    uint8 public constant decimals = ${decimals};

    bool public constant isWrappedBridgeToken = true;
    uint256 public immutable originChainId = ${params.originChainId};
    address public immutable originTokenAddress = ${originAddrLiteral};
    address public immutable deployer;
    address public bridgeCustodian;

    uint256 public totalSupply;
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;
    mapping(bytes32 => bool) public processedOriginTx;

    uint256 private constant _NOT_ENTERED = 1;
    uint256 private constant _ENTERED = 2;
    uint256 private _reentrancyStatus = _NOT_ENTERED;

    event Transfer(address indexed from, address indexed to, uint256 value);
    event Approval(address indexed owner, address indexed spender, uint256 value);
    event WrappedMinted(address indexed recipient, uint256 amount, bytes32 indexed originLockTxHash);
    event UnwrapRequested(address indexed burner, uint256 amount, address indexed originRecipient, uint256 originChainId);
    event CustodianUpdated(address indexed previousCustodian, address indexed newCustodian);

    modifier nonReentrant() {
        require(_reentrancyStatus != _ENTERED, "ReentrancyGuard: llamada reentrante bloqueada");
        _reentrancyStatus = _ENTERED;
        _;
        _reentrancyStatus = _NOT_ENTERED;
    }

    modifier onlyBridge() {
        require(
            msg.sender == bridgeCustodian || msg.sender == deployer,
            "Solo el custodio del puente puede acunar"
        );
        _;
    }

    constructor(
        address initialRecipient,
        uint256 initialLockedAmount,
        bytes32 originLockTxHash,
        address systemBridgeCustodian
    ) {
        require(initialRecipient != address(0), "Destinatario invalido");
        deployer = msg.sender;
        bridgeCustodian = systemBridgeCustodian != address(0) ? systemBridgeCustodian : msg.sender;
        emit CustodianUpdated(address(0), bridgeCustodian);
        if (initialLockedAmount > 0) {
            processedOriginTx[originLockTxHash] = true;
            totalSupply = initialLockedAmount;
            balanceOf[initialRecipient] = initialLockedAmount;
            emit Transfer(address(0), initialRecipient, initialLockedAmount);
            emit WrappedMinted(initialRecipient, initialLockedAmount, originLockTxHash);
        }
    }

    function mintWrapped(address recipient, uint256 amount, bytes32 originLockTxHash) external onlyBridge {
        require(recipient != address(0), "Destinatario invalido");
        require(amount > 0, "Monto invalido");
        require(!processedOriginTx[originLockTxHash], "Transaccion de origen ya procesada");
        processedOriginTx[originLockTxHash] = true;
        totalSupply += amount;
        balanceOf[recipient] += amount;
        emit Transfer(address(0), recipient, amount);
        emit WrappedMinted(recipient, amount, originLockTxHash);
    }

    function claimMintWithBridgeSignature(
        address recipient,
        uint256 amount,
        bytes32 originLockTxHash,
        uint8 v,
        bytes32 r,
        bytes32 s
    ) external {
        require(recipient != address(0), "Destinatario invalido");
        require(amount > 0, "Monto invalido");
        require(!processedOriginTx[originLockTxHash], "Transaccion de origen ya procesada");
        bytes32 messageHash = keccak256(
            abi.encodePacked(
                "TERRABRIDGE_MINT_V1",
                block.chainid,
                address(this),
                recipient,
                amount,
                originLockTxHash
            )
        );
        bytes32 ethSignedHash = keccak256(
            abi.encodePacked("\\x19Ethereum Signed Message:\\n32", messageHash)
        );
        address recovered = ecrecover(ethSignedHash, v, r, s);
        require(
            recovered != address(0) && recovered == bridgeCustodian,
            "Firma del puente invalida"
        );
        processedOriginTx[originLockTxHash] = true;
        totalSupply += amount;
        balanceOf[recipient] += amount;
        emit Transfer(address(0), recipient, amount);
        emit WrappedMinted(recipient, amount, originLockTxHash);
    }

    function burnForUnwrap(uint256 amount, address originRecipient) external nonReentrant {
        require(originRecipient != address(0), "Destinatario en cadena origen invalido");
        require(balanceOf[msg.sender] >= amount && amount > 0, "Saldo wrapped insuficiente");
        balanceOf[msg.sender] -= amount;
        totalSupply -= amount;
        emit Transfer(msg.sender, address(0), amount);
        emit UnwrapRequested(msg.sender, amount, originRecipient, originChainId);
    }

    function transfer(address to, uint256 amount) external nonReentrant returns (bool) {
        _transfer(msg.sender, to, amount);
        return true;
    }

    function approve(address spender, uint256 amount) external nonReentrant returns (bool) {
        require(spender != address(0), "Spender invalido");
        allowance[msg.sender][spender] = amount;
        emit Approval(msg.sender, spender, amount);
        return true;
    }

    function increaseAllowance(address spender, uint256 addedValue) external nonReentrant returns (bool) {
        require(spender != address(0), "Spender invalido");
        uint256 nextAllowance = allowance[msg.sender][spender] + addedValue;
        allowance[msg.sender][spender] = nextAllowance;
        emit Approval(msg.sender, spender, nextAllowance);
        return true;
    }

    function decreaseAllowance(address spender, uint256 subtractedValue) external nonReentrant returns (bool) {
        require(spender != address(0), "Spender invalido");
        uint256 currentAllowance = allowance[msg.sender][spender];
        require(currentAllowance >= subtractedValue, "Allowance insuficiente");
        uint256 nextAllowance = currentAllowance - subtractedValue;
        allowance[msg.sender][spender] = nextAllowance;
        emit Approval(msg.sender, spender, nextAllowance);
        return true;
    }

    function transferFrom(address from, address to, uint256 amount) external nonReentrant returns (bool) {
        uint256 allowed = allowance[from][msg.sender];
        require(allowed >= amount, "Allowance insuficiente");
        if (allowed != type(uint256).max) {
            allowance[from][msg.sender] = allowed - amount;
            emit Approval(from, msg.sender, allowance[from][msg.sender]);
        }
        _transfer(from, to, amount);
        return true;
    }

    function transferAndCall(address to, uint256 amount, bytes calldata data) external nonReentrant returns (bool) {
        _transfer(msg.sender, to, amount);
        uint256 codeSize;
        assembly { codeSize := extcodesize(to) }
        if (codeSize > 0) {
            (bool ok, bytes memory ret) = to.call(
                abi.encodeWithSelector(0xa4c0ed36, msg.sender, amount, data)
            );
            if (!ok) {
                if (ret.length > 0) {
                    assembly { revert(add(ret, 32), mload(ret)) }
                }
                revert("ERC677: callback onTokenTransfer rechazado");
            }
            require(
                ret.length == 0 || (ret.length >= 32 && abi.decode(ret, (uint256)) != 0),
                "ERC677: onTokenTransfer retorno false"
            );
        }
        return true;
    }

    function transferCustodian(address newCustodian) external onlyBridge {
        require(newCustodian != address(0), "Custodio invalido");
        emit CustodianUpdated(bridgeCustodian, newCustodian);
        bridgeCustodian = newCustodian;
    }

    function _transfer(address from, address to, uint256 amount) internal {
        require(from != address(0) && to != address(0), "Direccion cero no permitida");
        require(balanceOf[from] >= amount, "Saldo insuficiente");
        balanceOf[from] -= amount;
        balanceOf[to] += amount;
        emit Transfer(from, to, amount);
    }
}
`;
}

export interface ContractTemplateItem {
  id: string;
  name: string;
  description: string;
  source: string;
}

export const CUSTOM_CONTRACT_TEMPLATES: ContractTemplateItem[] = [
  {
    id: 'bridge-vault',
    name: 'Bóveda de Puente EVM (Lock & Release)',
    description: 'Contrato de custodia no malicioso con eventos LockAsset para operar como bóveda del puente.',
    source: `// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

interface IERC20Minimal {
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
    function transfer(address to, uint256 amount) external returns (bool);
}

contract BlessBridgeVault {
    address public owner;
    bool private _locked;
    uint256 public bridgeNonce;

    event NativeLocked(
        address indexed sender,
        address indexed destinationRecipient,
        uint256 destinationChainId,
        uint256 amount,
        uint256 indexed nonce
    );

    event TokenLocked(
        address indexed token,
        address indexed sender,
        address indexed destinationRecipient,
        uint256 destinationChainId,
        uint256 amount,
        uint256 nonce
    );

    event AssetsReleased(address indexed token, address indexed recipient, uint256 amount);

    modifier onlyOwner() {
        require(msg.sender == owner, "Solo propietario");
        _;
    }

    modifier nonReentrant() {
        require(!_locked, "Reentrancy bloqueado");
        _locked = true;
        _;
        _locked = false;
    }

    constructor() {
        owner = msg.sender;
    }

    function lockNative(uint256 destinationChainId, address destinationRecipient) external payable nonReentrant {
        require(msg.value > 0, "Monto debe ser mayor a cero");
        require(destinationRecipient != address(0), "Destinatario invalido");
        bridgeNonce += 1;
        emit NativeLocked(msg.sender, destinationRecipient, destinationChainId, msg.value, bridgeNonce);
    }

    function lockERC20(
        address token,
        uint256 amount,
        uint256 destinationChainId,
        address destinationRecipient
    ) external nonReentrant {
        require(token != address(0) && destinationRecipient != address(0), "Direccion invalida");
        require(amount > 0, "Monto invalido");
        require(IERC20Minimal(token).transferFrom(msg.sender, address(this), amount), "transferFrom fallo");
        bridgeNonce += 1;
        emit TokenLocked(token, msg.sender, destinationRecipient, destinationChainId, amount, bridgeNonce);
    }

    function releaseNative(address payable recipient, uint256 amount) external onlyOwner nonReentrant {
        require(recipient != address(0), "Destinatario invalido");
        require(address(this).balance >= amount, "Fondos insuficientes");
        (bool ok, ) = recipient.call{value: amount}("");
        require(ok, "Transferencia nativa fallo");
        emit AssetsReleased(address(0), recipient, amount);
    }

    function releaseERC20(address token, address recipient, uint256 amount) external onlyOwner nonReentrant {
        require(token != address(0) && recipient != address(0), "Direccion invalida");
        require(IERC20Minimal(token).transfer(recipient, amount), "Transferencia ERC20 fallo");
        emit AssetsReleased(token, recipient, amount);
    }
}
`,
  },
  {
    id: 'escrow-custody',
    name: 'Escrow Seguro con Árbitro',
    description: 'Contrato de depósito en garantía con liberación o reembolso protegido contra reentrancy.',
    source: `// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

contract SecureEscrow {
    address public immutable depositor;
    address public immutable beneficiary;
    address public immutable arbiter;
    bool public released;
    bool private _locked;

    event Deposited(address indexed from, uint256 amount);
    event Released(address indexed to, uint256 amount);
    event Refunded(address indexed to, uint256 amount);

    modifier nonReentrant() {
        require(!_locked, "Reentrancy bloqueado");
        _locked = true;
        _;
        _locked = false;
    }

    constructor(address _beneficiary, address _arbiter) payable {
        require(_beneficiary != address(0) && _arbiter != address(0), "Direccion invalida");
        depositor = msg.sender;
        beneficiary = _beneficiary;
        arbiter = _arbiter;
        if (msg.value > 0) {
            emit Deposited(msg.sender, msg.value);
        }
    }

    receive() external payable {
        emit Deposited(msg.sender, msg.value);
    }

    function release() external nonReentrant {
        require(msg.sender == arbiter || msg.sender == depositor, "Sin autorizacion");
        require(!released, "Ya liberado");
        uint256 balance = address(this).balance;
        require(balance > 0, "Sin fondos");
        released = true;
        (bool ok, ) = payable(beneficiary).call{value: balance}("");
        require(ok, "Envio fallido");
        emit Released(beneficiary, balance);
    }

    function refund() external nonReentrant {
        require(msg.sender == arbiter, "Solo arbitro");
        require(!released, "Ya liberado");
        uint256 balance = address(this).balance;
        require(balance > 0, "Sin fondos");
        released = true;
        (bool ok, ) = payable(depositor).call{value: balance}("");
        require(ok, "Reembolso fallido");
        emit Refunded(depositor, balance);
    }
}
`,
  },
  {
    id: 'nft-collection',
    name: 'Colección NFT ERC-721 Minimalista',
    description: 'Contrato NFT estándar con suministro máximo y URI base configurable por propietario.',
    source: `// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

contract TerraNFTCollection {
    string public name;
    string public symbol;
    string public baseURI;
    address public owner;
    uint256 public maxSupply;
    uint256 public totalMinted;

    mapping(uint256 => address) public ownerOf;
    mapping(address => uint256) public balanceOf;
    mapping(uint256 => address) public getApproved;

    event Transfer(address indexed from, address indexed to, uint256 indexed tokenId);
    event Approval(address indexed owner, address indexed approved, uint256 indexed tokenId);

    modifier onlyOwner() {
        require(msg.sender == owner, "Solo propietario");
        _;
    }

    constructor(string memory _name, string memory _symbol, string memory _baseURI, uint256 _maxSupply) {
        require(_maxSupply > 0, "Suministro invalido");
        name = _name;
        symbol = _symbol;
        baseURI = _baseURI;
        maxSupply = _maxSupply;
        owner = msg.sender;
    }

    function mint(address to) external onlyOwner returns (uint256) {
        require(to != address(0), "Destino invalido");
        require(totalMinted < maxSupply, "Coleccion agotada");
        totalMinted += 1;
        uint256 tokenId = totalMinted;
        ownerOf[tokenId] = to;
        balanceOf[to] += 1;
        emit Transfer(address(0), to, tokenId);
        return tokenId;
    }

    function transferFrom(address from, address to, uint256 tokenId) external {
        require(to != address(0), "Destino invalido");
        require(ownerOf[tokenId] == from, "Propietario incorrecto");
        require(msg.sender == from || getApproved[tokenId] == msg.sender, "No autorizado");
        balanceOf[from] -= 1;
        balanceOf[to] += 1;
        ownerOf[tokenId] = to;
        delete getApproved[tokenId];
        emit Transfer(from, to, tokenId);
    }

    function approve(address to, uint256 tokenId) external {
        require(ownerOf[tokenId] == msg.sender, "No eres el titular");
        getApproved[tokenId] = to;
        emit Approval(msg.sender, to, tokenId);
    }
}
`,
  },
];
