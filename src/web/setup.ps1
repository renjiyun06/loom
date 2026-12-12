[CmdletBinding()]
param(
    [string] $ListenAddress = '127.0.0.1',
    [ValidateRange(1, 65535)] [int] $Port = 8443
)

$ErrorActionPreference = 'Stop'
& npm.cmd --prefix $PSScriptRoot ci --ignore-scripts --no-audit --no-fund
if ($LASTEXITCODE -ne 0) { throw 'Loom Web dependency installation failed.' }
$loomRoot = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$configPath = Join-Path $loomRoot 'config/web.local.json'
$statePath = Join-Path $loomRoot 'state/web'
$tlsPath = Join-Path $statePath 'tls'
$loginPath = Join-Path $statePath 'login-password.txt'
$username = 'loom'
$rootKey = Join-Path $tlsPath 'loom-web-ca.key'
$rootCertificate = Join-Path $tlsPath 'loom-web-ca.pem'
$phoneCertificate = Join-Path $tlsPath 'loom-web-ca.cer'
$serverKey = Join-Path $tlsPath 'server.key'
$serverCertificate = Join-Path $tlsPath 'server.pem'
$utf8 = [System.Text.UTF8Encoding]::new($false)

$gitDirectories = @($env:ProgramFiles, ${env:ProgramFiles(x86)}, (Join-Path $env:LOCALAPPDATA 'Programs'))
$openSsl = $gitDirectories | Where-Object { $_ } | ForEach-Object {
    Join-Path $_ 'Git/usr/bin/openssl.exe'
} | Where-Object { Test-Path -LiteralPath $_ -PathType Leaf } | Select-Object -First 1
if (-not $openSsl) {
    $openSsl = (Get-Command openssl.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1).Source
}
if (-not $openSsl) { throw 'OpenSSL was not found. Install Git for Windows or put OpenSSL on PATH.' }

function Invoke-OpenSsl {
    param([string[]] $Options, [switch] $Check, [switch] $Capture)

    # Windows PowerShell treats redirected native stderr as PowerShell errors.
    $ErrorActionPreference = 'Continue'
    $commandOutput = & $openSsl @Options 2>$null
    $status = $LASTEXITCODE
    if ($Check) { return ($status -eq 0) }
    if ($status -ne 0) { throw "OpenSSL $($Options[0]) failed with exit code $status." }
    if ($Capture) { return ($commandOutput -join "`n") }
}

function Test-KeyPair {
    param([string] $Key, [string] $Certificate)

    try {
        $keyPublic = Invoke-OpenSsl @('pkey', '-in', $Key, '-pubout') -Capture
        $certificatePublic = Invoke-OpenSsl @('x509', '-in', $Certificate, '-noout', '-pubkey') -Capture
        return ($keyPublic -ceq $certificatePublic)
    } catch { return $false }
}

function Publish-File {
    param([string] $Staged, [string] $Destination)

    if ([System.IO.File]::Exists($Destination)) {
        [System.IO.File]::Replace($Staged, $Destination, [NullString]::Value)
    } else {
        [System.IO.File]::Move($Staged, $Destination)
    }
}

function New-RandomBytes {
    param([int] $Count)

    $bytes = [byte[]]::new($Count)
    $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
    try { $rng.GetBytes($bytes) } finally { $rng.Dispose() }
    return ,$bytes
}

function Get-LoginPasswordHash {
    param([string] $File, [string] $Salt)
    $runtimePath = Join-Path $loomRoot 'config/runtime.json'
    $node = if (Test-Path -LiteralPath $runtimePath) {
        $runtime = [System.IO.File]::ReadAllText($runtimePath) | ConvertFrom-Json
        $configured = $runtime.paths.nodeExecutable
        if ($configured) {
            if ([System.IO.Path]::IsPathRooted($configured)) { $configured }
            else { Join-Path $loomRoot $configured }
        }
    }
    if (-not $node -or -not (Test-Path -LiteralPath $node -PathType Leaf)) {
        $node = (Get-Command node.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1).Source
    }
    if (-not $node) { throw 'Node.js is required to set up Loom Web login.' }

    $script = @'
import {readFileSync} from 'node:fs';
import {scryptSync} from 'node:crypto';
const [file, salt] = process.argv.slice(2);
const password = readFileSync(file, 'utf8').trim();
console.log(scryptSync(password, Buffer.from(salt, 'hex'), 32).toString('hex'));
'@
    $hash = $script | & $node --input-type=module - $File $Salt
    if ($LASTEXITCODE -ne 0 -or $hash -cnotmatch '^[0-9a-f]{64}$') {
        throw 'Could not hash the Loom Web password.'
    }
    return $hash
}

# Protect credentials and the CA signing key from other ordinary Windows users.
$identity = [System.Security.Principal.WindowsIdentity]::GetCurrent()
$permissions = [System.Security.AccessControl.DirectorySecurity]::new()
$permissions.SetAccessRuleProtection($true, $false)
foreach ($sid in @($identity.User, [System.Security.Principal.SecurityIdentifier]::new('S-1-5-18'),
        [System.Security.Principal.SecurityIdentifier]::new('S-1-5-32-544'))) {
    $rule = [System.Security.AccessControl.FileSystemAccessRule]::new(
        $sid, 'FullControl', 'ContainerInherit,ObjectInherit', 'None', 'Allow')
    $permissions.AddAccessRule($rule)
}
[void] [System.IO.Directory]::CreateDirectory($statePath, $permissions)
# Persist just the changed access rules. Set-Acl may also request the SACL.
[System.IO.Directory]::SetAccessControl($statePath, $permissions)
[void] [System.IO.Directory]::CreateDirectory($tlsPath)
$lock = [System.IO.File]::Open((Join-Path $statePath 'setup.lock'), 'OpenOrCreate', 'ReadWrite', 'None')
$staging = Join-Path $tlsPath ('setup-' + [Guid]::NewGuid().ToString('N'))

try {
    $previous = if (Test-Path -LiteralPath $configPath) {
        [System.IO.File]::ReadAllText($configPath) | ConvertFrom-Json
    } else { $null }
    if ($previous -and -not $PSBoundParameters.ContainsKey('ListenAddress')) { $ListenAddress = $previous.listenAddress }
    if ($previous -and -not $PSBoundParameters.ContainsKey('Port')) { $Port = $previous.port }
    $address = $null
    if (-not [System.Net.IPAddress]::TryParse($ListenAddress, [ref] $address) -or
        $address.ToString() -notmatch '^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)') {
        throw 'ListenAddress must be a loopback or private IPv4 address.'
    }
    if ($Port -lt 1 -or $Port -gt 65535) { throw 'Port must be between 1 and 65535.' }
    $ListenAddress = $address.ToString()
    $certAddress = $ListenAddress.Split('%')[0]

    [void] [System.IO.Directory]::CreateDirectory($staging)
    $rootExists = Test-Path -LiteralPath $rootCertificate -PathType Leaf
    $rootKeyExists = Test-Path -LiteralPath $rootKey -PathType Leaf
    if ($rootExists -ne $rootKeyExists) { throw 'The local CA is incomplete. Restore its certificate and signing key before continuing.' }
    if (-not $rootExists) {
        $newRootKey = Join-Path $staging 'loom-web-ca.key'
        $newRootCertificate = Join-Path $staging 'loom-web-ca.pem'
        $rootConfig = Join-Path $staging 'root.cnf'
        [System.IO.File]::WriteAllText($rootConfig, @'
[req]
distinguished_name = dn
[dn]
[ca_extensions]
basicConstraints = critical,CA:TRUE,pathlen:0
keyUsage = critical,keyCertSign,cRLSign
subjectKeyIdentifier = hash
'@, $utf8)
        Invoke-OpenSsl @('genpkey', '-algorithm', 'RSA', '-pkeyopt', 'rsa_keygen_bits:3072', '-out', $newRootKey)
        Invoke-OpenSsl @('req', '-new', '-x509', '-sha256', '-days', '3650', '-subj', '/CN=Loom Web Local CA',
            '-config', $rootConfig, '-extensions', 'ca_extensions', '-key', $newRootKey, '-out', $newRootCertificate)
        Publish-File $newRootKey $rootKey
        Publish-File $newRootCertificate $rootCertificate
    }
    if (-not (Test-KeyPair $rootKey $rootCertificate)) { throw 'The local CA certificate and signing key do not match.' }
    $newPhoneCertificate = Join-Path $staging 'loom-web-ca.cer'
    Invoke-OpenSsl @('x509', '-in', $rootCertificate, '-outform', 'DER', '-out', $newPhoneCertificate)
    if (-not [System.IO.File]::Exists($phoneCertificate) -or
        (Get-FileHash -LiteralPath $newPhoneCertificate).Hash -ne (Get-FileHash -LiteralPath $phoneCertificate).Hash) {
        Publish-File $newPhoneCertificate $phoneCertificate
    }

    $keepLeaf = (Test-Path -LiteralPath $serverKey -PathType Leaf) -and
        (Test-Path -LiteralPath $serverCertificate -PathType Leaf) -and
        (Test-KeyPair $serverKey $serverCertificate) -and
        (Invoke-OpenSsl @('x509', '-in', $serverCertificate, '-noout', '-checkend', '2592000') -Check) -and
        (Invoke-OpenSsl @('verify', '-CAfile', $rootCertificate, '-purpose', 'sslserver', '-verify_ip', $certAddress, $serverCertificate) -Check)
    if (-not $keepLeaf) {
        if (-not (Invoke-OpenSsl @('x509', '-in', $rootCertificate, '-noout', '-checkend', '31536000') -Check)) {
            throw 'The local CA expires before a new 365-day certificate would expire.'
        }
        $newServerKey = Join-Path $staging 'server.key'
        $newServerCertificate = Join-Path $staging 'server.pem'
        $request = Join-Path $staging 'server.csr'
        $leafConfig = Join-Path $staging 'leaf.cnf'
        $ipNames = @('127.0.0.1', $certAddress) | Select-Object -Unique | ForEach-Object { "IP:$_" }
        [System.IO.File]::WriteAllText($leafConfig, @"
[req]
distinguished_name = dn
[dn]
[server_extensions]
basicConstraints = critical,CA:FALSE
keyUsage = critical,digitalSignature,keyEncipherment
extendedKeyUsage = serverAuth
subjectAltName = DNS:localhost,$($ipNames -join ',')
subjectKeyIdentifier = hash
authorityKeyIdentifier = keyid
"@, $utf8)
        Invoke-OpenSsl @('genpkey', '-algorithm', 'RSA', '-pkeyopt', 'rsa_keygen_bits:2048', '-out', $newServerKey)
        Invoke-OpenSsl @('req', '-new', '-sha256', '-subj', '/CN=Loom Web', '-config', $leafConfig,
            '-key', $newServerKey, '-out', $request)
        Invoke-OpenSsl @('x509', '-req', '-in', $request, '-CA', $rootCertificate, '-CAkey', $rootKey,
            '-CAserial', (Join-Path $staging 'ca.srl'), '-CAcreateserial', '-days', '365', '-sha256',
            '-extfile', $leafConfig, '-extensions', 'server_extensions', '-out', $newServerCertificate)
        Invoke-OpenSsl @('verify', '-CAfile', $rootCertificate, '-purpose', 'sslserver', '-verify_ip', $certAddress, $newServerCertificate)
        Publish-File $newServerKey $serverKey
        Publish-File $newServerCertificate $serverCertificate
    }

    if ($previous -and ($previous.username -or $previous.passwordSalt)) {
        if ($previous.username -cne $username -or $previous.passwordSalt -notmatch '^[0-9a-fA-F]{32}$' -or
            $previous.passwordHash -notmatch '^[0-9a-fA-F]{64}$') {
            throw 'Existing Loom Web login settings are invalid.'
        }
        $passwordSalt = $previous.passwordSalt.ToLowerInvariant()
        $passwordHash = $previous.passwordHash.ToLowerInvariant()
    } else {
        if ([System.IO.File]::Exists($loginPath)) {
            $password = [System.IO.File]::ReadAllText($loginPath).Trim()
            if ($password -notmatch '^[A-Za-z0-9_-]{32}$') { throw 'The existing initial login file has an invalid password.' }
        } else {
            $password = [Convert]::ToBase64String((New-RandomBytes 24)).Replace('+', '-').Replace('/', '_')
            $stagedLogin = Join-Path $staging 'login-password.txt'
            [System.IO.File]::WriteAllText($stagedLogin, $password + "`r`n", $utf8)
            Publish-File $stagedLogin $loginPath
        }
        $passwordSalt = [BitConverter]::ToString((New-RandomBytes 16)).Replace('-', '').ToLowerInvariant()
        $passwordHash = Get-LoginPasswordHash $loginPath $passwordSalt
    }

    $settings = [ordered] @{
        listenAddress = $ListenAddress
        port = $Port
        username = $username
        passwordSalt = $passwordSalt
        passwordHash = $passwordHash
        certificate = 'state/web/tls/server.pem'
        privateKey = 'state/web/tls/server.key'
    }
    if ($previous -and $previous.publicOrigin) {
        $settings.publicOrigin = $previous.publicOrigin
    }
    if ($previous -and $null -ne $previous.extensionLoopbackPort) {
        $settings.extensionLoopbackPort = $previous.extensionLoopbackPort
    }
    $settingsJson = ($settings | ConvertTo-Json) + "`r`n"
    if (-not [System.IO.File]::Exists($configPath) -or [System.IO.File]::ReadAllText($configPath) -cne $settingsJson) {
        $stagedConfig = Join-Path $staging 'web.local.json'
        [System.IO.File]::WriteAllText($stagedConfig, $settingsJson, $utf8)
        Publish-File $stagedConfig $configPath
    }
    Write-Output "Web HTTPS setup complete. Client CA certificate: $phoneCertificate"
    if (Test-Path -LiteralPath $loginPath) { Write-Output "Login password file: $loginPath" }
} finally {
    try {
        if ([System.IO.Directory]::Exists($staging)) {
            foreach ($stagedFile in [System.IO.Directory]::GetFiles($staging)) { [System.IO.File]::Delete($stagedFile) }
            [System.IO.Directory]::Delete($staging)
        }
    } finally { $lock.Dispose() }
}
