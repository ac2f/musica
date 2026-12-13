# Musica 🎧 sesine göre benzer şarkılar

Spotify ve Apple Music'in "benzer şarkılar"ı çoğunlukla **aynı türden** ya da **başkalarının da dinlediği**
şarkılardan seçilir. Musica bunun yerine şarkıların **sesini** analiz eder: seçtiğin şarkıya tını, ritim,
armoni ve enerji açısından en çok benzeyenleri bulur ve tek dokunuşla Spotify'da veya Apple Music'te açar.

- **Sadece telefon yeterli.** Kurulum ve kullanım tamamen tarayıcıdan yapılır; bilgisayar, sunucu, API anahtarı ya da ücretli hesap gerekmez.
- **Analiz cihazında yapılır.** Adayların 30 saniyelik önizlemeleri indirilir ve telefonda sinyal işleme ile karşılaştırılır.
- **Ayarlanabilir benzerlik.** Tını, doku, ritim, armoni ve enerji ağırlıklarını değiştirdiğinde liste anında yeniden sıralanır.
- **Karışım modu.** En fazla 3 başlangıç şarkısı seçilebilir; sonuçlar bu şarkıların ortak sesine göre sıralanır.

Ayrıntılı mühendislik ve tasarım planı: [PROJE_PLANI.md](PROJE_PLANI.md)

## Telefondan yayına alma (tek seferlik, yaklaşık 2 dakika)

Uygulama `docs/` klasöründe, derleme adımı olmayan statik bir PWA'dır. GitHub Pages ile ücretsiz yayınlanır.

1. Telefonda tarayıcıdan `github.com/ac2f/musica` adresini aç (GitHub uygulaması ayarları göstermez; tarayıcıda gerekirse "Masaüstü sitesi"ni seç).
2. **Depo özelse:** GitHub Pages özel depolarda yalnızca GitHub Pro / Team ile çalışır. Pro yoksa
   **Settings → General → Danger Zone → Change visibility → Public** ile depoyu herkese açık yap.
   Depoda gizli bilgi yok.
3. **Settings → Pages → Build and deployment**:
   - Source: **Deploy from a branch**
   - Branch: **master**, klasör: **/docs** → **Save**
4. 1–2 dakika sonra uygulama `https://ac2f.github.io/musica/` adresinde yayında olur.
5. Ana ekrana ekle:
   - **iPhone (Safari):** Paylaş → Ana Ekrana Ekle
   - **Android (Chrome):** ⋮ → Uygulamayı yükle. Kurduktan sonra Spotify veya Apple Music'te bir şarkıda **Paylaş → Musica** seçebilirsin.

## Kullanım

1. Şarkı adını yaz ya da Spotify, Apple Music veya Deezer şarkı linkini yapıştır.
2. Doğru şarkıyı **Seç**, ardından **Benzerlerini bul**'a dokun.
3. Sonuçlar analiz ilerledikçe sıralanır (80 aday için Wi-Fi'da yaklaşık 20–40 sn).
   Her sonuçta benzerlik puanı, beş boyutun ayrı ayrı benzerliği, tempo ve ton bilgisi bulunur.
4. ▶ önizleme dinle · **Spotify** / **Apple Music** ile aç · **＋ Tohum** ile o şarkıdan keşfe devam et · ♥ kaydet.
5. **Neye göre benzesin?** bölümünde hazır ayarları (Ses rengi, Groove, Duygu) ya da kaydırıcıları kullan.

Mobil veri notu: her aday yaklaşık 300–500 KB'lık bir önizleme demektir (80 aday ≈ 30 MB).
Analiz edilen şarkılar cihazda önbelleğe alınır ve tekrar indirilmez.

## Nasıl çalışır?

| Adım | Ne yapılıyor |
|---|---|
| Aday havuzu | Deezer'dan ilişkili sanatçılar, onların çevresi, sanatçı radyosu ve tür listesi. Sanatçı başına en fazla 2 parça |
| Ses analizi | FFT, 40 bantlı mel spektrum, MFCC (tını), spektral merkez / roll-off / düzlük / bas oranı (doku), onset akısı ve otokorelasyonla tempo ve vuruş netliği (ritim), kroma, ton ve majör/minör eğilimi (armoni), ses yüksekliği ve dinamik aralık (enerji) |
| Karşılaştırma | Havuz üzerinde dayanıklı z-skor; grup başına benzerlik; kullanıcının ağırlıklarıyla toplam puan. Tempo oktav hatalarına dayanıklı (70 ≈ 140 BPM) |
| Linkler | Spotify: arama linki (uygulamayı açar). Apple Music: iTunes Search API ile doğrudan şarkı linki, bulunamazsa arama linki |

Neden Spotify / Apple Music API'si değil? Spotify, `audio-features`, `recommendations` ve `related-artists`
uç noktalarını yeni uygulamalara kapattı. Apple Music API ise ücretli geliştirici hesabı istiyor.
Musica yalnızca anahtarsız ve herkese açık kaynakları kullanır, bu yüzden kısıtlamaya takılmaz.

## Geliştirme

```bash
npm test               # birim testleri (DSP, benzerlik, link ayrıştırma)
node tests/e2e.mjs     # gerçek API'lerle uçtan uca test (Playwright, telefon görünümü)
npm run serve          # http://localhost:8080
```

Tüm geliştirme doğrudan `master` dalında yapılır. GitHub Pages da bu daldaki `docs/` klasöründen yayınlanır,
yani `master`'a gönderilen her güncelleme 1–2 dakika içinde uygulamaya yansır.
