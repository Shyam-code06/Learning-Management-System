pipeline {
  agent any

  environment {
    KUBECONFIG   = '/var/lib/jenkins/.kube/config'
    NAMESPACE    = 'lms'
    REGISTRY     = 'ghcr.io'
    SERVER_IMAGE = 'ghcr.io/shyam-code06/lms-server'
    CLIENT_IMAGE = 'ghcr.io/shyam-code06/lms-client'
    IMAGE_TAG    = "${env.BUILD_NUMBER}"
  }

  stages {
    stage('Checkout') {
      steps {
        checkout scm
      }
    }

    stage('Build Docker Images') {
      steps {
        sh """
          docker build -t ${SERVER_IMAGE}:${IMAGE_TAG} -t ${SERVER_IMAGE}:latest ./server
          docker build --build-arg VITE_API_URL=/api -t ${CLIENT_IMAGE}:${IMAGE_TAG} -t ${CLIENT_IMAGE}:latest ./client
        """
      }
    }

    stage('Push Images to GHCR') {
      steps {
        withCredentials([usernamePassword(
          credentialsId: 'ghcr-creds',
          usernameVariable: 'GHCR_USER',
          passwordVariable: 'GHCR_PASS'
        )]) {
          sh """
            echo "\$GHCR_PASS" | docker login ${REGISTRY} -u "\$GHCR_USER" --password-stdin
            docker push ${SERVER_IMAGE}:${IMAGE_TAG}
            docker push ${SERVER_IMAGE}:latest
            docker push ${CLIENT_IMAGE}:${IMAGE_TAG}
            docker push ${CLIENT_IMAGE}:latest
            docker logout ${REGISTRY}
          """
        }
      }
    }

    stage('Deploy to k3s') {
      steps {
        sh """
          kubectl apply -f k8s/namespace.yaml
          kubectl apply -f k8s/mongo.yaml
          kubectl apply -f k8s/chroma.yaml
          kubectl apply -f k8s/server.yaml
          kubectl apply -f k8s/client.yaml
          kubectl apply -f k8s/hpa.yaml
          kubectl apply -f k8s/ingress.yaml

          kubectl set image -n ${NAMESPACE} deployment/lms-server server=${SERVER_IMAGE}:${IMAGE_TAG}
          kubectl set image -n ${NAMESPACE} deployment/lms-client client=${CLIENT_IMAGE}:${IMAGE_TAG}

          kubectl rollout status -n ${NAMESPACE} deployment/lms-server --timeout=180s
          kubectl rollout status -n ${NAMESPACE} deployment/lms-client --timeout=180s
        """
      }
    }
  }

  post {
    always {
      sh 'docker image prune -f || true'
    }
  }
}
