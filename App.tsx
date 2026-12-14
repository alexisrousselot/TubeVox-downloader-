import React, { useState } from 'react';
import Header from './components/Header';
import UrlInput from './components/UrlInput';
import AudioGenerator from './components/AudioGenerator';
import { LoadingState, VideoMetadata } from './types';
import { fetchVideoMetadata } from './services/extractionService';
import { FileText, Download, AlertCircle, Film } from 'lucide-react';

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

      <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 pt-12">
        {/* Hero Section */}
        <div className="text-center mb-12">
          <h2 className="text-4xl md:text-5xl font-extrabold text-white mb-4 tracking-tight">
            Téléchargeur Audio &amp; Vidéo <span className="text-transparent bg-clip-text bg-gradient-to-r from-indigo-400 to-cyan-400">YouTube</span>
          </h2>
          <p className="text-lg text-gray-400 max-w-2xl mx-auto">
            Téléchargez l&apos;audio (MP3, M4A, WebM) ou la vidéo en MP4 jusqu&apos;en 1080p directement depuis l&apos;application, ou obtenez une transcription textuelle complète.
          </p>
        </div>

        {/* Input Section */}
        <div className="mb-12">
          <UrlInput onAnalyze={handleAnalyze} loadingState={loadingState} />
          {analyzeError && (
            <div className="max-w-2xl mx-auto mt-3 flex items-center gap-2 text-red-400 text-sm bg-red-950/30 p-3 rounded-lg border border-red-900/50">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{analyzeError}</span>
            </div>
          )}
        </div>

        {/* Dynamic Content Area */}
        <div className="transition-all duration-500 ease-in-out">
          {!videoMetadata && loadingState !== LoadingState.ANALYZING && (
            <div className="grid grid-cols-1 md:grid-cols-3 gap-6 max-w-5xl mx-auto">
              <FeatureCard
                icon={<Download className="w-6 h-6 text-indigo-400" />}
                title="Audio Direct"
                description="Extrayez et convertissez la piste audio en MP3, M4A ou WebM directement dans l'application."
              />
              <FeatureCard
                icon={<Film className="w-6 h-6 text-cyan-400" />}
                title="Vidéo MP4 HD"
                description="Téléchargez la vidéo complète avec le son en MP4 (360p, 480p, 720p HD ou 1080p Full HD)."
              />
              <FeatureCard
                icon={<FileText className="w-6 h-6 text-purple-400" />}
                title="Transcription Textuelle"
                description="Transformez automatiquement les paroles en texte clair, copiable et exportable en .TXT."
              />
            </div>
          )}

          {videoMetadata && (
            <div>
              <div className="flex items-center gap-2 mb-4 px-2">
                <div className="h-px bg-gray-800 flex-1" />
                <span className="text-xs uppercase tracking-wider text-gray-500 font-semibold">Espace Média</span>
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