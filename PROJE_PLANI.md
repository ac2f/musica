# Musica: ses analiziyle benzer şarkı keşfi (proje planı)

## Sorun
Spotify ve Apple Music'in "benzer şarkılar" özellikleri çoğunlukla **işbirlikçi filtreleme**
(başkaları ne dinledi) ve **tür etiketleri** üzerine kurulu. Bu yüzden sonuçlar aynı türden
ya da aynı kitlenin dinlediği şarkılar oluyor; aynı **müzikal karakteri** taşıyan şarkılar değil.

## Çözüm
Aday şarkıların 30 saniyelik önizlemelerini telefonda indirip **sinyal işleme ile analiz eden**
ve seçilen şarkıya **sesi en çok benzeyenleri** sıralayan bir PWA (telefona kurulabilen web uygulaması).
Aday havuzu geniş tutulur (benzer sanatçılar, onların benzerleri, tür listeleri, sanatçı radyosu),
ama **sıralama tamamen sesin kendisine göre** yapılır. Sonuçlar tek dokunuşla Spotify'da veya
Apple Music'te açılır.

## Kısıtlar ve kararlar
| Konu | Durum | Karar |
|---|---|---|
| Spotify Web API (audio-features, recommendations, related-artists) | Yeni uygulamalarda Kasım 2024'ten beri kapalı | Kullanılmıyor. Spotify yalnızca link açmak ve oEmbed (CORS açık, anahtarsız) için kullanılıyor |
| Apple Music API | Ücretli geliştirici hesabı ve token gerekli | Kullanılmıyor. iTunes Search API (anahtarsız, CORS açık) kullanılıyor |
| Deezer API | Anahtarsız, CORS yok, JSONP var | JSONP ile aday havuzu ve önizlemeler (önizleme CDN'inde CORS açık) |
| Sunucu | Maliyet ve bakım yükü getirir | Yok. Her şey tarayıcıda çalışır, statik barındırma yeterli |
| Bilgisayar gereksinimi | İstenmiyor | Kurulum ve kullanım tamamen telefondan yapılır (README'de adımlar var) |

## Mimari
```
docs/                      → GitHub Pages ile yayınlanan uygulama (derleme adımı yok)
  index.html, styles.css, manifest.webmanifest, sw.js, icon.svg
  js/features.js           → saf DSP: FFT, MFCC, spektral, kroma, ton, tempo, dinamik (Node'da da test edilir)
  js/worker.js             → özellik çıkarımı (arayüzü dondurmamak için Web Worker)
  js/audio.js              → önizleme indirme + çözme (OfflineAudioContext) + 22.05 kHz mono
  js/sources.js            → Deezer JSONP, iTunes, Spotify oEmbed, link ayrıştırma
  js/candidates.js         → aday havuzu üretimi (çeşitlilik ve sanatçı başı sınır)
  js/similarity.js         → grup bazlı ağırlıklı benzerlik (tını / doku / ritim / armoni / enerji)
  js/store.js              → IndexedDB önbellek (analiz edilen şarkı tekrar indirilmez)
  js/app.js                → arayüz ve durum yönetimi
tests/                     → Node birim testleri ve Playwright uçtan uca test
.github/workflows/ci.yml   → her push'ta testler
```

## Benzerlik modeli
Her önizleme için yaklaşık 60 boyutlu bir ses parmak izi çıkarılır. Boyutlar beş gruba ayrılır,
her grubun ağırlığı kullanıcı tarafından ayarlanabilir:

1. **Tını**: MFCC 1–12 ortalama ve sapma (enstrüman ve ses rengi)
2. **Doku / prodüksiyon**: spektral merkez, bant genişliği, roll-off, düzlük, bas ve tiz oranı, ZCR
3. **Ritim**: tempo (oktav hatalarına dayanıklı: 70 ve 140 BPM yakın sayılır), vuruş netliği, onset yoğunluğu, akı
4. **Armoni**: majör/minör eğilimi, tonal netlik, toniğe döndürülmüş kroma profili (tondan bağımsız)
5. **Enerji / dinamik**: ses yüksekliği, dinamik aralık, değişkenlik

Normalizasyon: havuz üzerinde ortanca ve MAD tabanlı dayanıklı z-skor.
Grup benzerliği: `exp(-ortalama(z farkı²) / 4)`; toplam skor, grup benzerliklerinin ağırlıklı ortalaması.
Birden fazla tohum şarkı seçilirse her adayın skoru tohumlara olan benzerliklerinin ortalamasıdır (karışım modu).

## Aday havuzu (keşif)
- Tohum sanatçının Deezer'daki benzer sanatçıları ve popüler parçaları
- İkinci derece benzer sanatçılar (geniş modda), böylece yalnızca "aynı kitle" ile sınırlı kalınmaz
- Sanatçı radyosu
- Albümün tür listesi (geniş modda)
- Sanatçı başına en fazla 2 parça; tohum sanatçı varsayılan olarak hariç

## Mobil deneyim
- PWA: ana ekrana eklenir, çevrimdışı kabuk (service worker)
- Android'de Spotify veya Apple Music'ten **Paylaş → Musica** (share target)
- iOS'ta link yapıştırma
- Sonuçlar analiz ilerledikçe sıralanır; önizleme dinleme, "bunu da tohum yap", favoriler, listeyi kopyalama

## Doğrulama
- Birim testleri: sentetik sinyallerde tempo (120 BPM klik), ton (A majör akor), MFCC ve kararlılık
- Gerçek önizlemelerle (ffmpeg ile çözülmüş) özellik testi
- Playwright: gerçek API'lerle arama, analiz ve sıralama akışı (mobil görünüm)

## Sürüm 1.1: duygu odaklı benzerlik
Kullanıcı geri bildirimi: "Welcome to the Machine" için ses rengi benzer ama hissi farklı (eğlenceli) şarkılar geliyordu.
Teşhis: el yapımı DSP ölçümleri duyguyu ayırt edemiyordu (puanlar 52–60 aralığına sıkışmıştı).
Çözüm:
- **MusiCNN** (Essentia) ile 200 boyutlu öğrenilmiş ses parmak izi, üzerine **duygu sınıflandırıcıları**
  (mutlu, hüzünlü, sakin, sert, parti) ve **valans/uyarılma** regresyonu (DEAM, emoMusic). Tamamen cihazda, TensorFlow.js (WASM).
- Model girdisi (mel spektrogram) Essentia ile birebir aynı üretilir; WASM bağımlılığı yok, testle sabitlendi.
- Yeni gruplar: **Duygu** ve **Karakter**. Varsayılan ön ayar *Aynı his*. **Duygu kapısı**, zıt hisli şarkıları aşağı iter.
- Aday havuzuna **şarkıyı içeren kullanıcı çalma listeleri** eklendi; farklı türlerden aynı hissi taşıyan adaylar geliyor.
- Sonuç: aynı örnekte ilk sıralar karanlık ve atmosferik parçalar oldu (Low, Roger Waters "Amused to Death",
  Bowie "Space Oddity", King Crimson); neşeli parçalar en altta. Puan aralığı 9–73'e açıldı.

## Yol haritası (sonraki adımlar)
- Spotify'a çalma listesi aktarma (kullanıcının kendi Spotify geliştirici uygulamasıyla PKCE; isteğe bağlı)
- Bölüm bazlı analiz (nakarat ve kıta ayrımı)
- Kullanıcı geri bildirimiyle ağırlıkları öğrenme (beğen / beğenme)
