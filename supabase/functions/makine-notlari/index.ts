// @ts-nocheck
// ═══════════════════════════════════════════════════════════════
//  ORİMAK Takip — Makine Notları sunucu parçası (Supabase Edge Function)
//  Kurulum: supabase/KURULUM.md › "Makine Notları"
//
//  Bu dosyada GİZLİ ANAHTAR YOKTUR. Oturumlar Asistan'ın st_oturum
//  tablosundan doğrulanır. PDF'ler kapalı depoda durur; tarayıcıya
//  yalnızca kısa süreli yükleme/açma bağlantısı verilir.
// ═══════════════════════════════════════════════════════════════

const SB_URL = (Deno.env.get('SUPABASE_URL') || '').replace(/\/+$/, '');
const SB_SERVICE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '';
const KULLANICI_TBL = encodeURIComponent('kullanıcılar');
const DEPO = 'makine-pdf';
const MB = 1024 * 1024;
const DOSYA_SINIR = 50 * MB;    // ücretsiz plan: dosya başına
const TOPLAM_SINIR = 900 * MB;  // ücretsiz plan toplam 1 GB; aynı projedeki diğer depolara pay bırakılır

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

async function istek(yol, method, body, prefer) {
  const h = { apikey: SB_SERVICE, Authorization: 'Bearer ' + SB_SERVICE };
  if (body !== undefined) h['Content-Type'] = 'application/json';
  if (prefer) h.Prefer = prefer;
  const r = await fetch(SB_URL + yol, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
  const t = await r.text();
  if (!r.ok) throw new Error(r.status + ': ' + t.slice(0, 300));
  return t ? JSON.parse(t) : null;
}
const db = (method, yol, body, prefer) => istek('/rest/v1/' + yol, method, body, prefer);
const depo = (method, yol, body) => istek('/storage/v1/' + yol, method, body);
const eq = (v) => 'eq.' + encodeURIComponent(String(v));
const DONDUR = 'return=representation';

function json(veri, durum) {
  return new Response(JSON.stringify(veri), { status: durum || 200, headers: { ...CORS, 'Content-Type': 'application/json; charset=utf-8' } });
}
class Hata extends Error { constructor(m, d) { super(m); this.durum = d || 400; } }

// Servis Takip'i görebilen admin/manager. Yetki her istekte veritabanından okunur.
async function kimlik(token) {
  if (!token) throw new Hata('oturum', 401);
  const o = await db('GET', 'st_oturum?select=kullanici,tur&token=' + eq(token));
  if (!o.length || o[0].tur !== 'site') throw new Hata('oturum', 401);
  const u = await db('GET', KULLANICI_TBL + '?select=kullanici_adi,rol,sayfalar&kullanici_adi=' + eq(o[0].kullanici));
  if (!u.length) throw new Hata('oturum', 401);
  const sayfalar = String(u[0].sayfalar || '').split(',').map((s) => s.trim()).filter(Boolean);
  const admin = u[0].rol === 'admin';
  if (!admin && (u[0].rol !== 'manager' || (sayfalar.length && !sayfalar.includes('SERVİS TAKİP')))) throw new Hata('Makine notlarını görme izniniz yok.', 403);
  return { ad: u[0].kullanici_adi, admin };
}
async function notBul(id, k) {
  const n = await db('GET', 'mk_notlar?select=*&id=' + eq(id));
  if (!n.length) throw new Hata('Not bulunamadı, silinmiş olabilir.', 404);
  if (k && !k.admin && n[0].yazan !== k.ad) throw new Hata('Bu notu yalnızca yazan kişi veya admin değiştirebilir.', 403);
  return n[0];
}
async function dosyaBul(id) {
  const d = await db('GET', 'mk_dosyalar?select=*&id=' + eq(id));
  if (!d.length) throw new Hata('PDF bulunamadı, silinmiş olabilir.', 404);
  return d[0];
}
// Önce depodan, sonra kayıttan: depoda sahipsiz dosya kalıp yer kaplamasın
async function dosyalariSil(liste) {
  if (!liste.length) return;
  await depo('DELETE', 'object/' + DEPO, { prefixes: liste.map((d) => d.yol) });
  await db('DELETE', 'mk_dosyalar?id=in.(' + liste.map((d) => d.id).join(',') + ')');
}

async function isle(g) {
  const k = await kimlik(g.token);

  if (g.islem === 'liste') {
    const [notlar, dosyalar] = await Promise.all([
      db('GET', 'mk_notlar?select=*&order=guncelleme.desc'),
      db('GET', 'mk_dosyalar?select=id,not_id,ad,boyut&hazir=eq.true&order=id.asc'),
    ]);
    return {
      notlar: notlar.map((n) => ({ ...n, degisir: k.admin || n.yazan === k.ad, dosyalar: dosyalar.filter((d) => d.not_id === n.id) })),
      kullanilan: dosyalar.reduce((t, d) => t + Number(d.boyut), 0), toplam: TOPLAM_SINIR, dosyaSinir: DOSYA_SINIR,
    };
  }

  if (g.islem === 'kaydet') {
    const baslik = String(g.baslik || '').trim().slice(0, 200), metin = String(g.metin || '').trim().slice(0, 50000);
    if (!baslik) throw new Hata('Başlık boş olamaz.');
    if (g.id) {
      await notBul(g.id, k);
      await db('PATCH', 'mk_notlar?id=' + eq(g.id), { baslik, metin, guncelleme: new Date().toISOString() });
      return { id: g.id };
    }
    return { id: (await db('POST', 'mk_notlar', { baslik, metin, yazan: k.ad }, DONDUR))[0].id };
  }

  if (g.islem === 'sil') {
    await notBul(g.id, k);
    await dosyalariSil(await db('GET', 'mk_dosyalar?select=id,yol&not_id=' + eq(g.id)));
    await db('DELETE', 'mk_notlar?id=' + eq(g.id));
    return { tamam: true };
  }

  if (g.islem === 'dosya_izin') {
    await notBul(g.not_id, k);
    const boyut = Number(g.boyut);
    if (!(boyut > 0)) throw new Hata('Dosya boş.');
    if (boyut > DOSYA_SINIR) throw new Hata('Dosya 50 MB sınırını aşıyor.');
    // Yarıda kalmış eski yüklemeleri temizle
    await dosyalariSil(await db('GET', 'mk_dosyalar?select=id,yol&hazir=eq.false&olusturma=lt.' + encodeURIComponent(new Date(Date.now() - 864e5).toISOString())));
    const hepsi = await db('GET', 'mk_dosyalar?select=boyut');
    if (hepsi.reduce((t, d) => t + Number(d.boyut), 0) + boyut > TOPLAM_SINIR) throw new Hata('PDF alanı (900 MB) doldu. Eski PDF\'lerden silip tekrar deneyin.');
    const yol = g.not_id + '/' + crypto.randomUUID() + '.pdf';
    const d = (await db('POST', 'mk_dosyalar', { not_id: g.not_id, ad: String(g.ad || 'dosya.pdf').slice(0, 200), yol, boyut, yukleyen: k.ad }, DONDUR))[0];
    const s = await depo('POST', 'object/upload/sign/' + DEPO + '/' + yol, {});
    return { id: d.id, url: SB_URL + '/storage/v1' + s.url };
  }

  if (g.islem === 'dosya_tamam') {
    const d = await dosyaBul(g.id);
    await notBul(d.not_id, k);
    const b = await depo('GET', 'object/info/' + DEPO + '/' + d.yol); // yüklenmediyse hata verir
    const gercek = Number(b && (b.size ?? (b.metadata && b.metadata.size))) || Number(d.boyut);
    await db('PATCH', 'mk_dosyalar?id=' + eq(d.id), { hazir: true, boyut: gercek });
    return { tamam: true };
  }

  if (g.islem === 'dosya_ac') {
    const d = await dosyaBul(g.id);
    const s = await depo('POST', 'object/sign/' + DEPO + '/' + d.yol, { expiresIn: 3600 });
    return { url: SB_URL + '/storage/v1' + s.signedURL };
  }

  if (g.islem === 'dosya_sil') {
    const d = await dosyaBul(g.id);
    await notBul(d.not_id, k);
    await dosyalariSil([d]);
    return { tamam: true };
  }

  throw new Hata('Bilinmeyen işlem.');
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return json({ tamam: true, servis: 'orimak-makine-notlari' });
  let g;
  try { g = await req.json(); } catch (_e) { return json({ hata: 'Geçersiz istek.' }, 400); }
  try {
    return json(await isle(g || {}));
  } catch (e) {
    if (e instanceof Hata) return json({ hata: e.message }, e.durum);
    return json({ hata: 'Sunucu hatası: ' + (e && e.message ? e.message : String(e)) }, 500);
  }
});
