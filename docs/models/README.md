# Müzik modelleri (Essentia / MTG-UPF)

Bu klasördeki model dosyaları **değiştirilmeden** Essentia model deposundan alınmıştır:
https://essentia.upf.edu/models/

- `msd-musicnn-1`: MusiCNN (Million Song Dataset), ses parmak izi (embedding) çıkarıcı
- `heads/mood_*-msd-musicnn-1-tfjs`: mutlu / hüzünlü / sakin / sert / parti sınıflandırıcıları
- `heads/deam-musicnn-msd-1-tfjs`, `heads/emomusic-musicnn-msd-1-tfjs`: valans ve uyarılma (arousal) tahmini

Telif hakkı © Universitat Pompeu Fabra (Music Technology Group). Lisans: CC BY-NC-ND 4.0
(ticari olmayan kullanım; bkz. `LICENSE.txt`). Musica ticari olmayan, kişisel bir projedir.

Atıf:
- Pons, J. & Serra, X. (2019). musicnn: Pre-trained convolutional neural networks for music audio tagging. ISMIR LBD.
- Alonso-Jiménez, P., Bogdanov, D., Pons, J. & Serra, X. (2020). TensorFlow audio models in Essentia. ICASSP.
- Aljanaki, A., Yang, Y.-H. & Soleymani, M. (2017). Developing a benchmark for emotional analysis of music. PLoS ONE (DEAM).

Not: Bu ortamdaki `msd-musicnn-1-tfjs.zip` arşivinin dosya adı başlıkları bozuk geldiği için içerik, CRC32
sağlamasıyla doğrulanarak birebir çıkarıldı; dosya içerikleri orijinalle aynıdır.
