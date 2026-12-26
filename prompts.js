/* ==========================================================================
   Laf Aramızda — Turkish Suffix Engine & Curated Prompt Decks
   ========================================================================== */

(function (global) {
  "use strict";

  const VOWELS = "aeıioöuü";
  const VOICELESS = "fstkçşhp";

  function toTrLower(str) {
    return String(str || "")
      .replace(/İ/g, "i")
      .replace(/I/g, "ı")
      .toLowerCase();
  }

  function trName(rawName, form) {
    const name = String(rawName || "").trim();
    if (!name || !form || form === "nom") return name;

    const lower = toTrLower(name);
    let lastVowel = "e";
    for (let i = lower.length - 1; i >= 0; i--) {
      if (VOWELS.includes(lower[i])) {
        lastVowel = lower[i];
        break;
      }
    }

    const lastChar = lower[lower.length - 1] || "";
    const endsWithVowel = VOWELS.includes(lastChar);
    const endsVoiceless = VOICELESS.includes(lastChar);

    let narrow = "i";
    let wide = "e";
    if (lastVowel === "a" || lastVowel === "ı") {
      narrow = "ı";
      wide = "a";
    } else if (lastVowel === "o" || lastVowel === "u") {
      narrow = "u";
      wide = "a";
    } else if (lastVowel === "ö" || lastVowel === "ü") {
      narrow = "ü";
      wide = "e";
    }

    switch (form) {
      case "gen":
        return `${name}'${endsWithVowel ? "n" : ""}${narrow}n`;
      case "acc":
        return `${name}'${endsWithVowel ? "y" : ""}${narrow}`;
      case "dat":
        return `${name}'${endsWithVowel ? "y" : ""}${wide}`;
      case "loc":
        return `${name}'${endsVoiceless ? "t" : "d"}${wide}`;
      case "abl":
        return `${name}'${endsVoiceless ? "t" : "d"}${wide}n`;
      default:
        return name;
    }
  }

  function escapeHtml(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function formatPromptText(template, focusName) {
    let text = String(template || "");
    text = text.replace(/\{X(?::(nom|gen|acc|dat|loc|abl))?\}/g, (_m, form) =>
      trName(focusName, form || "nom")
    );
    text = text.replace(/\[X\]/gi, focusName);
    return text;
  }

  function formatPromptHtml(template, focusName) {
    let html = escapeHtml(String(template || ""));
    html = html.replace(/\{X(?::(nom|gen|acc|dat|loc|abl))?\}/g, (_m, form) => {
      const rendered = escapeHtml(trName(focusName, form || "nom"));
      return `<span class="prompt-focus-highlight">${rendered}</span>`;
    });
    html = html.replace(/\[X\]/gi, `<span class="prompt-focus-highlight">${escapeHtml(focusName)}</span>`);
    html = html.replace(/___+/g, `<span class="prompt-blank" aria-label="boşluk">&nbsp;</span>`);
    return html;
  }

  const DECKS = {
    sohbet: {
      id: "sohbet",
      label: "Son 3-4 Saatten",
      description: "Bugünkü muhabbetten ve anlık gözlemlerden doğan sorular",
      prompts: [
        'Bugünkü sohbette {X:gen} aklında en çok kalan ama dışarı vurmadığı detay: "___"',
        'Bu son birkaç saatte {X:gen} "şimdi bunu söylemeyeyim" diye içinden yuttuğu cümle: "___"',
        "Bugünkü muhabbetten sonra {X:gen} eve giderken telefonda Google'da aratacağı ilk şey: ___",
        'Az önce dönen sohbetlerden birinde {X} aslında içinden şunu geçiriyordu: "___"',
        "Bu ortamda ilk 15 dakikada {X:gen} gözüne çarpan ama kimseye söylemediği detay: ___",
        'Yarın sabah {X} bu akşamı başka bir arkadaşına anlatırken kuracağı ilk cümle: "___"',
        "Bugün konuşulan konulardan biri {X:dat} hiç beklenmedik bir şekilde şunu hatırlattı: ___",
        'Eğer şu an ışıklar kesilse, {X:gen} karanlıkta ilk söyleyeceği cümle: "___"',
        "Bugünkü sohbette {X:acc} gizlice en çok şaşırtan an: ___",
        'Bu masadaki sohbet bir podcast bölümü olsaydı, {X:gen} bölüm için koyacağı başlık: "___"',
        'Bugün konuşurken {X:gen} "tamam, bu insanlarla anlaşılır" dediği an: ___',
        "Bugün konuşulanlar arasında {X:gen} aslında pek fikri olmadığı ama çaktırmadan kafa salladığı şey: ___",
        "Bu gecenin sonunda {X:gen} kafasında dönmeye devam edecek tek fikir: ___",
        'Bugün {X} bir ara telefonuna bakarken aslında düşündüğü şey: "___"',
        'Masada herkes bir anlığına sustuğunda {X:gen} aklından geçen rastgele cümle: "___"',
        'Bugünkü muhabbet yarın mesajlaşarak devam etse, {X:gen} konuyu açacağı ilk cümle: "___"',
        "Bu akşam eve döndüğünde {X:gen} kendi kendine gülüp hatırlayacağı küçük an: ___",
        "Bu masadakilerle 10 saatlik tren yolculuğuna çıksa, {X:gen} yanına mutlaka alacağı garip şey: ___",
      ],
    },
    karakter: {
      id: "karakter",
      label: "Karakter & Tepki",
      description: "Klişesiz, kişiyi anlık okuyarak tahmin edilebilecek sorular",
      prompts: [
        '{X:acc} tek bir cümleyle anında çileden çıkarmak istersen şunu söylemen yeterli: "___"',
        '{X} hakkında bu masadaki çoğu kişinin bilmediği ama duyunca "tam {X:gen} işi" diyeceği gerçek: ___',
        "{X:gen} telefonunda asla silmediği ama başkasına gösterirken hafif çekineceği şey: ___",
        "{X:gen} herkes normal sanırken aslında fena halde takıntılı olduğu küçük bir detay: ___",
        "Bir kafede garson siparişi tamamen yanlış getirse, {X:gen} vereceği en gerçekçi tepki: ___",
        '{X:gen} hayatında "iyi ki yapmışım" dediği en plansız ve dürtüsel karar: ___',
        '{X:gen} "ben asla öyle bir şey yapmam" deyip sonunda kendini yaparken bulduğu şey: ___',
        "{X} bir sabah hesabında sebepsiz yere 1 milyon dolar görse, ilk 10 dakikada yapacağı en saçma şey: ___",
        "{X:gen} çocukken gerçek sandığı ama büyüyünce gülerek hatırladığı bir inanç: ___",
        'Gece saat 03.00\'te {X:gen} uykusunu kaçıran en gereksiz düşünce: "___"',
        "{X:gen} yeni tanıştığı birinde ilk 5 dakikada fark edip içinden not verdiği şey: ___",
        "{X:gen} gizli bir süper gücü olsa kesin şu kadar tuhaf ama işlevsel bir şey olurdu: ___",
        '{X:gen} "ben aslında çok sakin bir insanım" cümlesinin anında bozulduğu durum: ___',
        "{X:gen} yıllardır başlayıp bir türlü tam bitiremediği o meşhur hevesi: ___",
        "{X} bir günlüğüne görünmez olsa, etik kuralları hafifçe esnetip yapacağı ilk şey: ___",
        "{X:gen} internette hakkında saatlerce kaybolduğu en garip konu: ___",
        "{X:gen} kendini şımartmak istediğinde yaptığı en tuhaf küçük kaçamak: ___",
        'Bir WhatsApp grubuna yanlışlıkla mesaj atıp hemen silse, {X} büyük ihtimalle şunu yazmıştır: "___"',
        "{X:gen} son zamanlarda aldığı en gereksiz ama hiç pişman olmadığı şey: ___",
        'Yabancı biriyle asansörde 30 saniye sessiz kalınca {X:gen} içinden geçirdiği cümle: "___"',
        '{X} bir gün anılarını kitap yapsa, kapağındaki alt başlık kesin şu olurdu: "___"',
        "{X:gen} dışarıdan çok soğukkanlı görünse de aslında fena halde gerildiği an: ___",
      ],
    },
    senaryo: {
      id: "senaryo",
      label: "Bu Masadan Senaryolar",
      description: "Ortamı diziye, filme veya absürt kurguya çeviren yaratıcı sorular",
      prompts: [
        "{X} kendi tarikatını kursa, gruba girmenin birinci kuralı kesin şu olurdu: ___",
        'Bu masadan bir dizi çekilse, {X:gen} jenerikteki tek cümlelik karakter özeti: "___"',
        "{X} bir yarışma programına katılsa, ilk haftada elenme sebebi muhtemelen şu olurdu: ___",
        'Uzaylılar dünyaya inip sadece {X} ile konuşsa, {X:gen} insanlığı savunmak için ilk cümlesi: "___"',
        '{X} küçük bir ülke kursa, anayasasının 1. maddesi şu olurdu: "___"',
        "{X} bir müzeye kendi hayatından tek bir eşya bağışlasa, vitrinde ne dururdu: ___",
        'Bir filmde {X} kötü karakter olsaydı, dünyayı ele geçirme sebebi şu olurdu: "___"',
        '{X} 20 yıl sonraki kendine tek cümlelik bir uyarı notu bıraksa: "___"',
        "{X:gen} hiç hazırlanmadan sahneye çıkıp 20 dakika konuşabileceği konu: ___",
        "{X} kendi kafesini açsa, menüdeki en tuhaf ama en çok satacak şey: ___",
        "Zombi kıyameti kopsa, {X:gen} gruptaki tek ama vazgeçilmez görevi şu olurdu: ___",
        "{X} bir süper kahraman olsaydı, tek zayıf noktası (kriptoniti) kesin şu olurdu: ___",
        "Şu an 100 yıl geçmişe ışınlansak, {X:gen} insanlara ilk anlatmaya çalışacağı şey: ___",
        '{X} bir mekâna 1 yıldızlı yorum yazsa, kafayı takacağı en spesifik detay: "___"',
        "{X:gen} evinde gizli bir kapı bulsak, açınca içeride karşımıza ne çıkardı: ___",
        "{X} bir günlüğüne belediye başkanı olsa, ilk 24 saatte yasaklayacağı şey: ___",
        'Yanlışlıkla bir ödül töreninde sahneye çağrılsa, {X:gen} doğaçlama ilk cümlesi: "___"',
        "{X:gen} kuracağı bir uygulama ya da girişimin kimsenin istemediği ama tutacak fikri: ___",
      ],
    },
  };

  function generatePromptsForTopic(rawTopic) {
    const topic = String(rawTopic || "").trim();
    if (!topic) return [];
    return [
      `Az önce konuştuğumuz "${topic}" konusu bir saat daha uzasaydı, {X} en sonunda kesin şunu derdi: "___"`,
      `"${topic}" muhabbeti dönerken {X:gen} aklından geçen ama söylemediği gerçek fikir: "___"`,
      `Eğer "${topic}" hakkında bir belgesel çekilse, {X:gen} kameraya vereceği en dürüst röportaj cümlesi: "___"`,
      `"${topic}" deyince {X:gen} gözünde anında canlanan en saçma sahne: ___`,
    ];
  }

  const ROOM_WORDS = [
    "KAHVE", "MASA", "SOHBET", "GECE", "CAY", "KEDI", "BLOF", "SIR",
    "MUM", "LIMON", "FINCAN", "FIRTINA", "KUZEY", "MARTI", "BULUT",
    "SEKER", "PASTA", "DOST", "KAPI", "SES", "NOT", "MÜZIK", "YILDIZ",
    "SAHIL", "DENIZ", "KUM", "ORMAN", "DALGA", "RADYO", "PLAK",
  ].map((w) =>
    w
      .replace(/Ü/g, "U")
      .replace(/Ö/g, "O")
      .replace(/Ş/g, "S")
      .replace(/Ç/g, "C")
      .replace(/Ğ/g, "G")
      .replace(/İ/g, "I")
  );

  function generateRoomCode() {
    const word = ROOM_WORDS[Math.floor(Math.random() * ROOM_WORDS.length)];
    const num = Math.floor(10 + Math.random() * 90);
    return `${word}${num}`;
  }

  const AVATARS = ["🦊", "🦉", "🐙", "🍵", "🕯️", "🎭", "🌙", "🍋", "🐈‍⬛", "🪴", "🎲", "☕"];

  global.LafPrompts = {
    DECKS,
    AVATARS,
    trName,
    escapeHtml,
    formatPromptText,
    formatPromptHtml,
    generatePromptsForTopic,
    generateRoomCode,
  };
})(window);
