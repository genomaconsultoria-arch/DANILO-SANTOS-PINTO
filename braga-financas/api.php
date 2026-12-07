<?php
/* =========================================================
   Braga Finanças · API da base compartilhada (PHP + MySQL)
   Genoma Consultoria
   - Login por PIN (gestor / financeiro), com bloqueio após tentativas erradas
   - Lançamentos, plano de contas e cadastros guardados no MySQL
   - Cada alteração vira uma "operação" registrada no histórico
   ========================================================= */
declare(strict_types=1);
header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store');
header('X-Content-Type-Options: nosniff');

const SESSAO_HORAS = 12;
const MAX_TENTATIVAS = 5;
const BLOQUEIO_MIN = 15;
const PINS_PADRAO = ['gestor' => '0000', 'financeiro' => '1111'];
const PAPEIS = ['master' => 'Master', 'gestor' => 'Gestor', 'financeiro' => 'Financeiro'];
const PIN_RE = '/^[0-9#]{4,12}$/';
const ANEXO_MAX = 15 * 1024 * 1024;   /* 15 MB por arquivo */
const ANEXO_EXT = ['pdf'=>1,'jpg'=>1,'jpeg'=>1,'png'=>1,'webp'=>1,'heic'=>1,'heif'=>1,'gif'=>1,'xml'=>1,'txt'=>1,'ofx'=>1,'csv'=>1,'xls'=>1,'xlsx'=>1,'doc'=>1,'docx'=>1,'zip'=>1];
const CAMPOS = ['d','t','fc','f','cc','c','co','s','ds','fv','st','v','e','fit','origem','nf'];

function resposta($dados, int $codigo = 200): void {
  http_response_code($codigo);
  echo json_encode($dados, JSON_UNESCAPED_UNICODE);
  exit;
}
function erro(string $msg, int $codigo = 400): void { resposta(['ok' => false, 'erro' => $msg], $codigo); }

$cfgArq = __DIR__ . '/dados/config.php';
if (!is_file($cfgArq)) erro('Configuração do banco não encontrada.', 500);
$CFG = require $cfgArq;

try {
  $pdo = new PDO("mysql:host={$CFG['host']};port={$CFG['port']};dbname={$CFG['banco']};charset=utf8mb4",
    $CFG['usuario'], $CFG['senha'], [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION, PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC]);
} catch (Throwable $e) {
  erro('Não foi possível conectar ao banco de dados.', 500);
}

/* ---------- Estrutura (criada na primeira chamada) ---------- */
function prepara(PDO $pdo): void {
  $pdo->exec("CREATE TABLE IF NOT EXISTS meta (k VARCHAR(40) PRIMARY KEY, v MEDIUMTEXT) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4");
  $versao = $pdo->query("SELECT v FROM meta WHERE k='esquema'")->fetchColumn();
  if ($versao === '2') return;
  $pdo->exec("CREATE TABLE IF NOT EXISTS anexos (id VARCHAR(40) PRIMARY KEY, lanc_id VARCHAR(40) NOT NULL, nome VARCHAR(200) NOT NULL,
    mime VARCHAR(100) NOT NULL, tamanho INT NOT NULL, arquivo VARCHAR(80) NOT NULL, papel VARCHAR(20) DEFAULT '',
    criado_em DATETIME DEFAULT CURRENT_TIMESTAMP, excluido TINYINT NOT NULL DEFAULT 0, INDEX (lanc_id), INDEX (excluido))
    ENGINE=InnoDB DEFAULT CHARSET=utf8mb4");
  $temNf = $pdo->query("SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='lancamentos' AND COLUMN_NAME='nf'");
  if ($pdo->query("SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='lancamentos'")->fetchColumn()
      && !(int)$temNf->fetchColumn()) $pdo->exec("ALTER TABLE lancamentos ADD COLUMN nf VARCHAR(40) NOT NULL DEFAULT ''");
  $pdo->exec("CREATE TABLE IF NOT EXISTS lancamentos (
    id VARCHAR(40) PRIMARY KEY, d DATE NULL, t VARCHAR(10) NOT NULL, fc VARCHAR(40) DEFAULT '', f VARCHAR(200) DEFAULT '',
    cc VARCHAR(40) DEFAULT '', c VARCHAR(120) DEFAULT '', co VARCHAR(120) DEFAULT '', s VARCHAR(120) DEFAULT '',
    ds TEXT, fv VARCHAR(20) DEFAULT '', st VARCHAR(20) DEFAULT '', v DECIMAL(14,2) NOT NULL DEFAULT 0, e VARCHAR(60) DEFAULT '',
    fit VARCHAR(160) DEFAULT '', origem VARCHAR(20) DEFAULT '', nf VARCHAR(40) NOT NULL DEFAULT '', excluido TINYINT NOT NULL DEFAULT 0,
    criado_em DATETIME DEFAULT CURRENT_TIMESTAMP, alterado_em DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    INDEX (d), INDEX (fit), INDEX (excluido)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4");
  $pdo->exec("CREATE TABLE IF NOT EXISTS plano (id VARCHAR(40) PRIMARY KEY, cod VARCHAR(40) DEFAULT '', centro VARCHAR(120) NOT NULL,
    conta VARCHAR(120) DEFAULT '', sub VARCHAR(120) DEFAULT '', base TINYINT NOT NULL DEFAULT 0, ordem INT NOT NULL DEFAULT 0) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4");
  $pdo->exec("CREATE TABLE IF NOT EXISTS fornecedores (id VARCHAR(40) PRIMARY KEY, cod VARCHAR(40) DEFAULT '', nome VARCHAR(200) NOT NULL,
    base TINYINT NOT NULL DEFAULT 0, ordem INT NOT NULL DEFAULT 0) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4");
  $pdo->exec("CREATE TABLE IF NOT EXISTS acessos (papel VARCHAR(20) PRIMARY KEY, pin_hash VARCHAR(255) NOT NULL, padrao TINYINT NOT NULL DEFAULT 1) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4");
  $pdo->exec("CREATE TABLE IF NOT EXISTS sessoes (token_hash CHAR(64) PRIMARY KEY, papel VARCHAR(20) NOT NULL, expira DATETIME NOT NULL) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4");
  $pdo->exec("CREATE TABLE IF NOT EXISTS tentativas (ip VARCHAR(64) PRIMARY KEY, n INT NOT NULL DEFAULT 0, ate DATETIME NULL) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4");
  $pdo->exec("CREATE TABLE IF NOT EXISTS historico (id INT AUTO_INCREMENT PRIMARY KEY, quando DATETIME DEFAULT CURRENT_TIMESTAMP,
    papel VARCHAR(20), acao VARCHAR(30), detalhe VARCHAR(300)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4");

  $pdo->beginTransaction();
  if ((int)$pdo->query("SELECT COUNT(*) FROM lancamentos")->fetchColumn() === 0) {
    $seed = json_decode((string)@file_get_contents(__DIR__ . '/dados/seed.json'), true);
    if (is_array($seed)) {
      $ins = $pdo->prepare("INSERT INTO lancamentos (id,d,t,fc,f,cc,c,co,s,ds,fv,st,v,e,origem) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,'planilha')");
      foreach ($seed['lancamentos'] ?? [] as $i => $l) {
        $ins->execute(['b'.$i, $l['d'] ?: null, $l['t'], $l['fc'] ?? '', $l['f'] ?? '', $l['cc'] ?? '', $l['c'] ?? '', $l['co'] ?? '',
          $l['s'] ?? '', $l['ds'] ?? '', $l['fv'] ?? '', $l['st'] ?? '', (float)$l['v'], $l['e'] ?? '']);
      }
      $ip = $pdo->prepare("INSERT INTO plano (id,cod,centro,conta,sub,base,ordem) VALUES (?,?,?,?,?,1,?)");
      foreach ($seed['plano'] ?? [] as $i => $p) $ip->execute(['pb'.$i, $p['cod'] ?? '', $p['centro'], $p['conta'] ?? '', $p['sub'] ?? '', $i]);
      $if = $pdo->prepare("INSERT INTO fornecedores (id,cod,nome,base,ordem) VALUES (?,?,?,1,?)");
      foreach ($seed['fornecedores'] ?? [] as $i => $f) $if->execute(['fb'.$i, $f['cod'] ?? '', $f['nome'], $i]);
      $pdo->prepare("REPLACE INTO meta (k,v) VALUES ('empresas',?)")->execute([json_encode($seed['empresas'] ?? [], JSON_UNESCAPED_UNICODE)]);
    }
  }
  /* PINs iniciais: os definidos em dados/config.php ('pins'); sem eles, os padrões (com troca obrigatória) */
  global $CFG;
  $pins = is_array($CFG['pins'] ?? null) ? $CFG['pins'] : PINS_PADRAO;
  foreach ($pins as $papel => $pin) {
    if (!isset(PAPEIS[$papel]) || !preg_match(PIN_RE, (string)$pin)) continue;
    $padrao = isset($CFG['pins']) ? 0 : 1;
    $pdo->prepare("INSERT IGNORE INTO acessos (papel,pin_hash,padrao) VALUES (?,?,?)")->execute([$papel, password_hash((string)$pin, PASSWORD_DEFAULT), $padrao]);
  }
  $pdo->exec("INSERT IGNORE INTO meta (k,v) VALUES ('rev','1')");
  $pdo->exec("REPLACE INTO meta (k,v) VALUES ('esquema','2')");
  $pdo->commit();
}
prepara($pdo);

/* ---------- Utilidades ---------- */
function ip(): string { return substr($_SERVER['REMOTE_ADDR'] ?? '0', 0, 64); }
function rev(PDO $pdo): int { return (int)$pdo->query("SELECT v FROM meta WHERE k='rev'")->fetchColumn(); }
function sobeRev(PDO $pdo): void { $pdo->exec("UPDATE meta SET v = CAST(v AS UNSIGNED) + 1 WHERE k='rev'"); }
function registra(PDO $pdo, string $papel, string $acao, string $detalhe): void {
  $pdo->prepare("INSERT INTO historico (papel,acao,detalhe) VALUES (?,?,?)")->execute([$papel, $acao, mb_substr($detalhe, 0, 300)]);
}
function idValido($id): bool { return is_string($id) && preg_match('/^[A-Za-z0-9_-]{1,40}$/', $id) === 1; }
function texto($v, int $max = 200): string { return mb_substr(trim((string)($v ?? '')), 0, $max); }
function limpaLanc(array $l): array {
  $d = (string)($l['d'] ?? '');
  return [
    'd' => preg_match('/^\d{4}-\d{2}-\d{2}$/', $d) ? $d : null,
    't' => ($l['t'] ?? '') === 'receita' ? 'receita' : 'despesa',
    'fc' => texto($l['fc'] ?? '', 40), 'f' => texto($l['f'] ?? ''), 'cc' => texto($l['cc'] ?? '', 40),
    'c' => texto($l['c'] ?? '', 120), 'co' => texto($l['co'] ?? '', 120), 's' => texto($l['s'] ?? '', 120),
    'ds' => texto($l['ds'] ?? '', 2000), 'fv' => in_array($l['fv'] ?? '', ['Fixo','Variável'], true) ? $l['fv'] : '',
    'st' => in_array($l['st'] ?? '', ['pago','pendente'], true) ? $l['st'] : '',
    'v' => round(abs((float)($l['v'] ?? 0)), 2), 'e' => texto($l['e'] ?? '', 60),
    'fit' => texto($l['fit'] ?? '', 160), 'origem' => texto($l['origem'] ?? '', 20),
    'nf' => texto($l['nf'] ?? '', 40),   /* nº da NFS-e emitida (receitas) */
  ];
}
function moeda(float $v): string { return 'R$ ' . number_format($v, 2, ',', '.'); }
function corpo(): array {
  $j = json_decode((string)file_get_contents('php://input'), true);
  return is_array($j) ? $j : [];
}
function sessao(PDO $pdo): string {
  $tok = $_SERVER['HTTP_X_TOKEN'] ?? '';
  if (!is_string($tok) || strlen($tok) < 20) erro('Sessão expirada. Entre novamente.', 401);
  $st = $pdo->prepare("SELECT papel FROM sessoes WHERE token_hash=? AND expira > NOW()");
  $st->execute([hash('sha256', $tok)]);
  $papel = $st->fetchColumn();
  if (!$papel) erro('Sessão expirada. Entre novamente.', 401);
  return (string)$papel;
}

/* ---------- Rotas ---------- */
$acao = $_GET['acao'] ?? '';

if ($acao === 'ping') resposta(['ok' => true, 'app' => 'braga-financas']);

if ($acao === 'login') {
  $pin = (string)(corpo()['pin'] ?? '');
  $t = $pdo->prepare("SELECT n, ate FROM tentativas WHERE ip=?"); $t->execute([ip()]);
  $tent = $t->fetch();
  if ($tent && $tent['ate'] && strtotime($tent['ate']) > time()) {
    erro('Muitas tentativas. Aguarde ' . BLOQUEIO_MIN . ' minutos e tente de novo.', 429);
  }
  $papelOk = null; $padrao = false;
  foreach ($pdo->query("SELECT papel, pin_hash, padrao FROM acessos")->fetchAll() as $a) {
    if (password_verify($pin, $a['pin_hash'])) { $papelOk = $a['papel']; $padrao = (bool)$a['padrao']; break; }
  }
  if (!$papelOk) {
    $n = ($tent ? (int)$tent['n'] : 0) + 1;
    $ate = $n >= MAX_TENTATIVAS ? date('Y-m-d H:i:s', time() + BLOQUEIO_MIN * 60) : null;
    $pdo->prepare("REPLACE INTO tentativas (ip,n,ate) VALUES (?,?,?)")->execute([ip(), $ate ? 0 : $n, $ate]);
    erro('PIN incorreto', 403);
  }
  $pdo->prepare("DELETE FROM tentativas WHERE ip=?")->execute([ip()]);
  $pdo->exec("DELETE FROM sessoes WHERE expira < NOW()");
  $token = bin2hex(random_bytes(32));
  $pdo->prepare("INSERT INTO sessoes (token_hash,papel,expira) VALUES (?,?,?)")
      ->execute([hash('sha256', $token), $papelOk, date('Y-m-d H:i:s', time() + SESSAO_HORAS * 3600)]);
  resposta(['ok' => true, 'token' => $token, 'papel' => $papelOk, 'trocarPin' => $padrao]);
}

$papel = sessao($pdo);
$gestor = in_array($papel, ['gestor', 'master'], true);   /* master = acesso total da Genoma */

if ($acao === 'sair') {
  $pdo->prepare("DELETE FROM sessoes WHERE token_hash=?")->execute([hash('sha256', $_SERVER['HTTP_X_TOKEN'] ?? '')]);
  resposta(['ok' => true]);
}

if ($acao === 'estado') {
  $r = rev($pdo);
  if (isset($_GET['rev']) && (int)$_GET['rev'] === $r) resposta(['ok' => true, 'mesmo' => true, 'rev' => $r]);
  $sql = "SELECT id,d,t,fc,f,cc,c,co,s,ds,fv,st,v,e,fit,origem,nf FROM lancamentos WHERE excluido=0" . ($gestor ? '' : " AND t='despesa'") . " ORDER BY d DESC, id";
  $lancs = $pdo->query($sql)->fetchAll();
  foreach ($lancs as &$l) { $l['v'] = (float)$l['v']; $l['d'] = $l['d'] ?: null; } unset($l);
  $plano = $pdo->query("SELECT id,cod,centro,conta,sub,base FROM plano ORDER BY base DESC, ordem, cod")->fetchAll();
  foreach ($plano as &$p) $p['base'] = (bool)$p['base']; unset($p);
  $forn = $pdo->query("SELECT id,cod,nome,base FROM fornecedores ORDER BY base DESC, ordem, nome")->fetchAll();
  foreach ($forn as &$f) $f['base'] = (bool)$f['base']; unset($f);
  $hist = $pdo->query("SELECT quando,papel,acao,detalhe FROM historico ORDER BY id DESC LIMIT 40")->fetchAll();
  $padroes = $pdo->query("SELECT papel FROM acessos WHERE padrao=1")->fetchAll(PDO::FETCH_COLUMN);
  $anexos = $pdo->query("SELECT a.id,a.lanc_id,a.nome,a.mime,a.tamanho,a.papel,a.criado_em FROM anexos a JOIN lancamentos l ON l.id=a.lanc_id
    WHERE a.excluido=0 AND l.excluido=0" . ($gestor ? '' : " AND l.t='despesa'") . " ORDER BY a.criado_em")->fetchAll();
  foreach ($anexos as &$a) $a['tamanho'] = (int)$a['tamanho']; unset($a);
  resposta(['ok' => true, 'rev' => $r, 'papel' => $papel,
    'empresas' => json_decode((string)$pdo->query("SELECT v FROM meta WHERE k='empresas'")->fetchColumn(), true) ?: [],
    'lancamentos' => $lancs, 'plano' => $plano, 'fornecedores' => $forn,
    'historico' => $gestor ? $hist : [], 'pinsPadrao' => $padroes, 'anexos' => $anexos]);
}

/* ---------- Anexos (comprovantes, notas, boletos) ---------- */
function pastaAnexos(): string {
  $dir = __DIR__ . '/dados/anexos';
  if (!is_dir($dir)) { @mkdir($dir, 0750, true); @file_put_contents($dir . '/.htaccess', "Require all denied\n"); }
  return $dir;
}
function lancPermitido(PDO $pdo, string $id, bool $gestor): array {
  $st = $pdo->prepare("SELECT t,v,f,ds FROM lancamentos WHERE id=? AND excluido=0"); $st->execute([$id]);
  $l = $st->fetch();
  if (!$l) erro('Esse lançamento não existe mais. Salve o lançamento e tente de novo.', 404);
  if (!$gestor && $l['t'] !== 'despesa') erro('O acesso Financeiro só anexa arquivos em despesas.', 403);
  return $l;
}

if ($acao === 'anexar') {
  $lanc = $_GET['lanc'] ?? '';
  if (!idValido($lanc)) erro('Lançamento inválido.');
  $l = lancPermitido($pdo, $lanc, $gestor);
  $f = $_FILES['arquivo'] ?? null;
  if (!$f || !is_array($f) || ($f['error'] ?? 1) !== UPLOAD_ERR_OK) {
    $e = $f['error'] ?? 0;
    erro(in_array($e, [UPLOAD_ERR_INI_SIZE, UPLOAD_ERR_FORM_SIZE], true) ? 'Arquivo grande demais (máx. 15 MB).' : 'Não recebemos o arquivo. Tente de novo.');
  }
  if ($f['size'] <= 0 || $f['size'] > ANEXO_MAX) erro('Arquivo grande demais (máx. 15 MB).');
  $nome = texto(basename(str_replace('\\', '/', (string)$f['name'])), 200) ?: 'arquivo';
  $ext = strtolower(pathinfo($nome, PATHINFO_EXTENSION));
  if (!isset(ANEXO_EXT[$ext])) erro('Tipo de arquivo não aceito. Use PDF, foto (JPG/PNG/HEIC), XML, planilha ou documento.');
  $mime = function_exists('mime_content_type') ? (string)@mime_content_type($f['tmp_name']) : '';
  if ($mime === '' ) $mime = 'application/octet-stream';
  if (preg_match('#(php|x-httpd|javascript|html|x-sh|x-executable)#i', $mime)) erro('Tipo de arquivo não aceito.');
  $id = 'an' . bin2hex(random_bytes(8));
  $arquivo = bin2hex(random_bytes(16)) . '.' . $ext;
  if (!move_uploaded_file($f['tmp_name'], pastaAnexos() . '/' . $arquivo)) erro('Não foi possível guardar o arquivo no servidor.', 500);
  $pdo->prepare("INSERT INTO anexos (id,lanc_id,nome,mime,tamanho,arquivo,papel) VALUES (?,?,?,?,?,?,?)")
      ->execute([$id, $lanc, $nome, $mime, (int)$f['size'], $arquivo, $papel]);
  registra($pdo, $papel, 'anexo', 'Anexou "' . $nome . '" · ' . moeda((float)$l['v']) . ' · ' . ($l['f'] ?: $l['ds']));
  sobeRev($pdo);
  resposta(['ok' => true, 'rev' => rev($pdo), 'anexo' => ['id' => $id, 'lanc_id' => $lanc, 'nome' => $nome, 'mime' => $mime,
    'tamanho' => (int)$f['size'], 'papel' => $papel, 'criado_em' => date('Y-m-d H:i:s')]]);
}

if ($acao === 'anexo') {
  $id = $_GET['id'] ?? '';
  if (!idValido($id)) erro('Anexo inválido.');
  $st = $pdo->prepare("SELECT * FROM anexos WHERE id=? AND excluido=0"); $st->execute([$id]);
  $a = $st->fetch();
  if (!$a) erro('Anexo não encontrado.', 404);
  lancPermitido($pdo, $a['lanc_id'], $gestor);
  $cam = pastaAnexos() . '/' . basename($a['arquivo']);
  if (!is_file($cam)) erro('O arquivo não está mais no servidor.', 404);
  header_remove('Content-Type');
  header('Content-Type: ' . $a['mime']);
  header('Content-Length: ' . filesize($cam));
  header("Content-Disposition: attachment; filename*=UTF-8''" . rawurlencode($a['nome']));
  header("Content-Security-Policy: default-src 'none'; sandbox");
  readfile($cam);
  exit;
}

if ($acao === 'op') {
  $op = corpo();
  $tipo = $op['tipo'] ?? '';
  $pdo->beginTransaction();
  try {
    switch ($tipo) {
      case 'add': {
        $lancs = is_array($op['lancs'] ?? null) ? $op['lancs'] : [];
        if (count($lancs) > 5000) throw new RuntimeException('Importação grande demais (máx. 5000 linhas).');
        $ins = $pdo->prepare("INSERT INTO lancamentos (id,d,t,fc,f,cc,c,co,s,ds,fv,st,v,e,fit,origem,nf) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)");
        $existeFit = $pdo->prepare("SELECT 1 FROM lancamentos WHERE fit=? AND fit<>'' AND excluido=0 LIMIT 1");
        $n = 0; $total = 0.0;
        foreach ($lancs as $l) {
          if (!idValido($l['id'] ?? null)) throw new RuntimeException('Lançamento sem identificação válida.');
          $x = limpaLanc($l);
          if (!$gestor && $x['t'] !== 'despesa') throw new RuntimeException('O acesso Financeiro só lança despesas.');
          if ($x['v'] <= 0) continue;
          if ($x['fit'] !== '') { $existeFit->execute([$x['fit']]); if ($existeFit->fetchColumn()) continue; }
          $ins->execute([$l['id'], $x['d'], $x['t'], $x['fc'], $x['f'], $x['cc'], $x['c'], $x['co'], $x['s'], $x['ds'], $x['fv'], $x['st'], $x['v'], $x['e'], $x['fit'], $x['origem'], $x['nf']]);
          $n++; $total += $x['v'];
        }
        if ($n === 1) { $x = limpaLanc($lancs[0]); registra($pdo, $papel, 'novo', ($x['t'] === 'receita' ? 'Receita ' : 'Despesa ') . moeda($x['v']) . ' · ' . ($x['f'] ?: $x['ds'])); }
        elseif ($n > 1) registra($pdo, $papel, 'importacao', "$n lançamentos importados (" . ($lancs[0]['origem'] ?? 'arquivo') . ") · " . moeda($total));
        break;
      }
      case 'edit': {
        $id = $op['id'] ?? null;
        if (!idValido($id)) throw new RuntimeException('Lançamento inválido.');
        $st = $pdo->prepare("SELECT * FROM lancamentos WHERE id=? AND excluido=0 FOR UPDATE"); $st->execute([$id]);
        $atual = $st->fetch();
        if (!$atual) throw new RuntimeException('Esse lançamento não existe mais (pode ter sido excluído por outra pessoa).');
        $novo = limpaLanc(array_merge($atual, array_intersect_key((array)($op['patch'] ?? []), array_flip(CAMPOS))));
        if (!$gestor && ($atual['t'] !== 'despesa' || $novo['t'] !== 'despesa')) throw new RuntimeException('O acesso Financeiro só altera despesas.');
        $sets = []; $vals = [];
        foreach (CAMPOS as $c) { $sets[] = "$c=?"; $vals[] = $novo[$c]; }
        $vals[] = $id;
        $pdo->prepare("UPDATE lancamentos SET " . implode(',', $sets) . " WHERE id=?")->execute($vals);
        $so = array_keys((array)($op['patch'] ?? []));
        if ($so === ['nf']) registra($pdo, $papel, 'nfse', ($novo['nf'] ? 'NFS-e nº ' . $novo['nf'] . ' registrada' : 'Nº da NFS-e removido') . ' · ' . moeda($novo['v']) . ' · ' . ($novo['f'] ?: $novo['ds']));
        else registra($pdo, $papel, 'edicao', ($so === ['st'] ? 'Status → ' . ($novo['st'] ?: 'não informado') : 'Editou') . ' · ' . moeda($novo['v']) . ' · ' . ($novo['f'] ?: $novo['ds']));
        break;
      }
      case 'del': {
        if (!$gestor) throw new RuntimeException('Só o Gestor pode excluir lançamentos.');
        $id = $op['id'] ?? null;
        if (!idValido($id)) throw new RuntimeException('Lançamento inválido.');
        $st = $pdo->prepare("SELECT t,v,f,ds FROM lancamentos WHERE id=?"); $st->execute([$id]); $l = $st->fetch();
        $pdo->prepare("UPDATE lancamentos SET excluido=1 WHERE id=?")->execute([$id]);
        if ($l) registra($pdo, $papel, 'exclusao', 'Excluiu ' . $l['t'] . ' ' . moeda((float)$l['v']) . ' · ' . ($l['f'] ?: $l['ds']));
        break;
      }
      case 'rmAnexo': {
        $id = $op['id'] ?? null;
        if (!idValido($id)) throw new RuntimeException('Anexo inválido.');
        $st = $pdo->prepare("SELECT a.nome, l.t FROM anexos a JOIN lancamentos l ON l.id=a.lanc_id WHERE a.id=?"); $st->execute([$id]);
        $a = $st->fetch();
        if (!$a) throw new RuntimeException('Anexo não encontrado.');
        if (!$gestor && $a['t'] !== 'despesa') throw new RuntimeException('O acesso Financeiro só mexe em anexos de despesas.');
        $pdo->prepare("UPDATE anexos SET excluido=1 WHERE id=?")->execute([$id]);
        registra($pdo, $papel, 'anexo', 'Removeu o anexo "' . $a['nome'] . '"');
        break;
      }
      case 'addPlano': {
        $p = (array)($op['item'] ?? []);
        if (!idValido($p['id'] ?? null) || texto($p['centro'] ?? '') === '') throw new RuntimeException('Informe ao menos o centro.');
        $pdo->prepare("INSERT INTO plano (id,cod,centro,conta,sub,base,ordem) VALUES (?,?,?,?,?,0,9999)")
            ->execute([$p['id'], texto($p['cod'] ?? '', 40), texto($p['centro'], 120), texto($p['conta'] ?? '', 120), texto($p['sub'] ?? '', 120)]);
        registra($pdo, $papel, 'plano', 'Nova conta: ' . texto($p['cod'] ?? '', 40) . ' ' . texto($p['centro'], 120) . ' › ' . texto($p['conta'] ?? '', 120));
        break;
      }
      case 'rmPlano': {
        $pdo->prepare("DELETE FROM plano WHERE id=? AND base=0")->execute([(string)($op['id'] ?? '')]);
        registra($pdo, $papel, 'plano', 'Removeu uma conta do plano');
        break;
      }
      case 'addForn': {
        $f = (array)($op['item'] ?? []);
        if (!idValido($f['id'] ?? null) || texto($f['nome'] ?? '') === '') throw new RuntimeException('Informe o nome.');
        $pdo->prepare("INSERT INTO fornecedores (id,cod,nome,base,ordem) VALUES (?,?,?,0,9999)")->execute([$f['id'], texto($f['cod'] ?? '', 40), texto($f['nome'])]);
        registra($pdo, $papel, 'cadastro', 'Novo cadastro: ' . texto($f['nome']));
        break;
      }
      case 'rmForn': {
        $pdo->prepare("DELETE FROM fornecedores WHERE id=? AND base=0")->execute([(string)($op['id'] ?? '')]);
        registra($pdo, $papel, 'cadastro', 'Removeu um cadastro');
        break;
      }
      case 'pin': {
        $alvo = (string)($op['papel'] ?? '');
        $pin = (string)($op['pin'] ?? '');
        if (!isset(PAPEIS[$alvo])) throw new RuntimeException('Acesso inválido.');
        $pode = $papel === 'master' || $alvo === $papel || ($papel === 'gestor' && $alvo === 'financeiro');
        if (!$pode) throw new RuntimeException('Você não pode trocar esse PIN.');
        if (!preg_match(PIN_RE, $pin)) throw new RuntimeException('Use de 4 a 12 caracteres: números e #.');
        if (in_array($pin, PINS_PADRAO, true)) throw new RuntimeException('Escolha um PIN diferente dos PINs iniciais.');
        foreach ($pdo->query("SELECT papel,pin_hash FROM acessos")->fetchAll() as $a) {
          if ($a['papel'] !== $alvo && password_verify($pin, $a['pin_hash'])) throw new RuntimeException('Esse PIN já é usado por outro acesso.');
        }
        $pdo->prepare("INSERT INTO acessos (papel,pin_hash,padrao) VALUES (?,?,0) ON DUPLICATE KEY UPDATE pin_hash=VALUES(pin_hash), padrao=0")->execute([$alvo, password_hash($pin, PASSWORD_DEFAULT)]);
        $pdo->prepare("DELETE FROM sessoes WHERE papel=? AND token_hash<>?")->execute([$alvo, hash('sha256', $_SERVER['HTTP_X_TOKEN'] ?? '')]);
        registra($pdo, $papel, 'acesso', 'PIN do ' . PAPEIS[$alvo] . ' alterado');
        break;
      }
      case 'restaurar': {
        if (!$gestor) throw new RuntimeException('Só o Gestor pode restaurar backup.');
        $b = (array)($op['dados'] ?? []);
        $insL = $pdo->prepare("REPLACE INTO lancamentos (id,d,t,fc,f,cc,c,co,s,ds,fv,st,v,e,fit,origem,nf,excluido) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,0)");
        $grava = function (array $l) use ($insL) {
          $x = limpaLanc($l);
          $insL->execute([$l['id'], $x['d'], $x['t'], $x['fc'], $x['f'], $x['cc'], $x['c'], $x['co'], $x['s'], $x['ds'], $x['fv'], $x['st'], $x['v'], $x['e'], $x['fit'], $x['origem'], $x['nf']]);
        };
        if (($b['formato'] ?? '') === 'braga-v4') {
          /* Backup completo: substitui a base inteira */
          $pdo->exec("UPDATE lancamentos SET excluido=1");
          foreach ((array)($b['lancamentos'] ?? []) as $l) if (idValido($l['id'] ?? null)) $grava($l);
          $pdo->exec("DELETE FROM plano WHERE base=0"); $pdo->exec("DELETE FROM fornecedores WHERE base=0");
          foreach ((array)($b['plano'] ?? []) as $p) if (empty($p['base']) && idValido($p['id'] ?? null) && texto($p['centro'] ?? '') !== '')
            $pdo->prepare("INSERT IGNORE INTO plano (id,cod,centro,conta,sub,base,ordem) VALUES (?,?,?,?,?,0,9999)")->execute([$p['id'], texto($p['cod'] ?? '', 40), texto($p['centro'], 120), texto($p['conta'] ?? '', 120), texto($p['sub'] ?? '', 120)]);
          foreach ((array)($b['fornecedores'] ?? []) as $f) if (empty($f['base']) && idValido($f['id'] ?? null) && texto($f['nome'] ?? '') !== '')
            $pdo->prepare("INSERT IGNORE INTO fornecedores (id,cod,nome,base,ordem) VALUES (?,?,?,0,9999)")->execute([$f['id'], texto($f['cod'] ?? '', 40), texto($f['nome'])]);
          registra($pdo, $papel, 'backup', 'Restaurou backup completo (' . count((array)($b['lancamentos'] ?? [])) . ' lançamentos)');
        } else {
          /* Backup do app antigo (alterações de um aparelho): aplica por cima da base */
          $n = 0;
          foreach ((array)($b['lancamentos'] ?? []) as $l) if (idValido($l['id'] ?? null)) { $grava($l); $n++; }
          foreach ((array)($b['editados'] ?? []) as $id => $patch) {
            if (!idValido($id)) continue;
            $st = $pdo->prepare("SELECT * FROM lancamentos WHERE id=?"); $st->execute([$id]); $atual = $st->fetch();
            if ($atual) { $grava(array_merge($atual, array_intersect_key((array)$patch, array_flip(CAMPOS)), ['id' => $id])); $n++; }
          }
          foreach ((array)($b['excluidos'] ?? []) as $id) if (idValido($id)) { $pdo->prepare("UPDATE lancamentos SET excluido=1 WHERE id=?")->execute([$id]); $n++; }
          foreach ((array)($b['plano'] ?? []) as $i => $p) if (texto($p['centro'] ?? '') !== '')
            $pdo->prepare("INSERT IGNORE INTO plano (id,cod,centro,conta,sub,base,ordem) VALUES (?,?,?,?,?,0,9999)")->execute([idValido($p['id'] ?? null) ? $p['id'] : 'pr' . substr(md5(json_encode($p)), 0, 12), texto($p['cod'] ?? '', 40), texto($p['centro'], 120), texto($p['conta'] ?? '', 120), texto($p['sub'] ?? '', 120)]);
          foreach ((array)($b['fornecedores'] ?? []) as $f) if (texto($f['nome'] ?? '') !== '')
            $pdo->prepare("INSERT IGNORE INTO fornecedores (id,cod,nome,base,ordem) VALUES (?,?,?,0,9999)")->execute([idValido($f['id'] ?? null) ? $f['id'] : 'fr' . substr(md5(json_encode($f)), 0, 12), texto($f['cod'] ?? '', 40), texto($f['nome'])]);
          registra($pdo, $papel, 'backup', "Aplicou backup de um aparelho ($n alterações)");
        }
        break;
      }
      default: throw new RuntimeException('Operação desconhecida.');
    }
    sobeRev($pdo);
    $pdo->commit();
  } catch (RuntimeException $e) {
    $pdo->rollBack();
    erro($e->getMessage(), 422);
  } catch (Throwable $e) {
    $pdo->rollBack();
    erro('Erro ao gravar no banco de dados.', 500);
  }
  resposta(['ok' => true, 'rev' => rev($pdo)]);
}

erro('Ação desconhecida.', 404);
