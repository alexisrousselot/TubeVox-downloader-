import React, { useState } from 'react';
import Header from './components/Header';
import UrlInput from './components/UrlInput';
import AudioGenerator from './components/AudioGenerator';
import { LoadingState, VideoMetadata } from './types';
import { fetchVideoMetadata } from './services/extractionService';
import { Scissors, Subtitles, Download, AlertCircle } from 'lucide-react';

function App() {
  const [loadingState, setLoadingState] = useState<LoadingState>(LoadingState.IDLE);
  const [videoMetadata, setVideoMetadata] = useState<VideoMetadata | null>(null);
  const [analyzeError, setAnalyzeError] = useState<string | null>(null);

  const handleAnalyze = async (url: string) => {
    setLoadingState(LoadingState.ANALYZING);
    setAnalyzeError(null);

    try {
      const metadata = await fetchVideoMetadata(url);
      setVideoMetadata(metadata);
      setLoadingState(LoadingState.IDLE);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to analyze YouTube URL.';
      setAnalyzeError(message);
      setLoadingState(LoadingState.ERROR);
    }
  };

  return (
    <div className="min-h-screen bg-gray-950 text-gray-100 font-sans pb-20">
      <Header />

      <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 pt-10">
        {/* Hero Section */}
        <div className="text-center mb-10">
          <h2 className="text-3xl md:text-5xl font-bold text-white mb-4 tracking-tight text-balance max-w-3xl mx-auto">
            Transformez vos vidéos paysage en <span className="text-indigo-400">clips verticaux 9:16</span>
          </h2>
          <p className="text-base md:text-lg text-gray-400 max-w-2xl mx-auto">
            Collez une URL YouTube pour ouvrir le studio de découpage dynamique, ajouter des sous-titres synchronisés mot par mot ou télécharger l&apos;audio et la vidéo.
          </p>
        </div>

        {/* Input Section */}
        <div className="mb-10">
          <UrlInput onAnalyze={handleAnalyze} loadingState={loadingState} />
          {analyzeError && (
            <div className="max-w-2xl mx-auto mt-3 flex items-center gap-2 text-red-400 text-sm bg-red-950/30 p-3 rounded-lg border border-red-900/50">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{analyzeError}</span>
            </div>
          )}
        </div>

        {/* Dynamic Content Area */}
        <div className="transition-all duration-300 ease-in-out">
          {!videoMetadata && loadingState !== LoadingState.ANALYZING && (
            <div className="grid grid-cols-1 md:grid-cols-3 gap-6 max-w-5xl mx-auto">
              <FeatureCard
                icon={<Scissors className="w-5 h-5 text-indigo-400" />}
                title="Découpage dynamique 9:16"
                description="Détectez automatiquement les meilleurs extraits (15s à 60s) et recadrez le format paysage en vertical avec suivi horizontal."
              />
              <FeatureCard
                icon={<Subtitles className="w-5 h-5 text-cyan-400" />}
                title="Sous-titres dynamiques"
                description="Générez, éditez et incrustez des sous-titres animés mot par mot avec styles et couleurs personnalisables."
              />
              <FeatureCard
                icon={<Download className="w-5 h-5 text-emerald-400" />}
                title="Export direct MP4 & Audio"
                description="Exportez vos clips verticaux en 720p/1080p, ou récupérez l'audio (MP3/M4A/WebM), la vidéo complète et la transcription."
              />
            </div>
          )}

          {videoMetadata && (
            <div>
              <div className="flex items-center gap-3 mb-4 px-1">
                <div className="h-px bg-gray-800 flex-1" />
                <span className="text-xs text-gray-500 font-medium">Studio de montage &amp; extraction</span>
                <div className="h-px bg-gray-800 flex-1" />
              </div>
              <AudioGenerator metadata={videoMetadata} />
            </div>
          )}
        </div>
      </main>
    </div>
  );
}

const FeatureCard = ({ icon, title, description }: { icon: React.ReactNode, title: string, description: string }) => (
  <div className="bg-gray-900/40 border border-gray-800/50 p-6 rounded-2xl hover:bg-gray-900/60 transition-colors">
    <div className="w-12 h-12 bg-gray-800 rounded-xl flex items-center justify-center mb-4 shadow-inner">
      {icon}
    </div>
    <h3 className="text-lg font-bold text-white mb-2">{title}</h3>
    <p className="text-sm text-gray-400 leading-relaxed">{description}</p>
  </div>
);

export default App;